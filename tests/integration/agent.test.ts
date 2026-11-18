/**
 * End to end, minus the browser: a real Temporal test server, a real worker, and a real Ably app.
 * Only the model is scripted, so the run is deterministic. `pnpm test:live` swaps in the real
 * model through the AI Gateway.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { gateway } from '@ai-sdk/gateway';
import { createHttpClient, createRealtimeClient, type InboundMessage } from '@ably/pubsub-server';
import { LiveObjects } from '@ably/pubsub-server/liveobjects';
import { vercelDecoder } from '@ably/ai-transport/vercel';
import type { LanguageModel } from 'ai';
import { shapeEntries } from '../../shared/agent-actions.js';
import { parseCanvas, type Shape, shapeKey } from '../../shared/canvas.js';
import {
  ACTION_MESSAGE_NAME,
  AGENT_CLIENT_ID,
  CANVAS_WORKFLOW_TYPE,
  channelNameFor,
  DEFAULT_MODEL,
  spaceChannelNameFor,
  TURN_MESSAGE_NAME,
  workflowIdForCanvas,
} from '../../shared/config.js';
import { replyText } from '../../shared/conversation.js';
import type { ActionEvent, PromptInput, StoredConversation, StreamHeaders, TurnEvent } from '../../shared/protocol.js';
import { createCanvasWorker } from '../../worker/create-worker.js';
import type { CanvasWorkflowState } from '../../worker/workflows.js';
import { ablyApiKey, liveModel, temporalCliPath } from '../support/env.js';
import { type ScriptedStep, scriptedModel } from '../support/mock-model.js';

const RED = '#ef4444';

const seedShape: Shape = {
  id: 'seed0001',
  kind: 'rectangle',
  x: 100,
  y: 100,
  width: 160,
  height: 100,
  color: '#3b82f6',
  text: '',
  z: 1,
};

interface Observed {
  events: { type: string; headers: Partial<StreamHeaders>; delta?: string; messageId?: string }[];
  actions: ActionEvent[];
  turns: TurnEvent[];
  agentSeenInSpace: boolean;
}

describe.skipIf(!ablyApiKey)('canvas agent', () => {
  let env: TestWorkflowEnvironment;
  const http = createHttpClient({ key: ablyApiKey, plugins: { LiveObjects } });
  const realtime = createRealtimeClient({ key: ablyApiKey });

  beforeAll(async () => {
    const executable = temporalCliPath();
    env = await TestWorkflowEnvironment.createLocal(
      executable ? { server: { executable: { type: 'existing-path', path: executable } } } : undefined,
    );
  });

  afterAll(async () => {
    realtime.close();
    await env?.teardown();
  });

  /** Subscribes the way a browser does: a decoder for the agent's stream, plus the status messages. */
  async function observe(client: typeof realtime, channelName: string, rewind?: string, onAction?: () => void) {
    const observed: Observed = { events: [], actions: [], turns: [], agentSeenInSpace: false };
    const decoder = vercelDecoder();
    decoder.onEvent(({ event, message }) => {
      if (!event) return;
      const chunk = event as { type: string; delta?: string; messageId?: string };
      observed.events.push({
        type: chunk.type,
        headers: (message.extras?.headers ?? {}) as Partial<StreamHeaders>,
        delta: chunk.delta,
        messageId: chunk.messageId,
      });
    });
    const channel = client.channels.get(channelName, rewind ? { params: { rewind } } : undefined);
    const onMessage = (message: InboundMessage) => {
      if (message.name === ACTION_MESSAGE_NAME) {
        observed.actions.push(message.data as ActionEvent);
        onAction?.();
      } else if (message.name === TURN_MESSAGE_NAME) observed.turns.push(message.data as TurnEvent);
      else decoder.receive(message);
    };
    await channel.subscribe(onMessage);
    return { observed, stop: () => channel.unsubscribe(onMessage) };
  }

  /**
   * Runs one prompt against a fresh canvas that holds the seed shape, and returns what a client saw.
   * With `lateJoiner`, a second client loads the stored conversation as soon as the first action
   * lands, and rewinds the channel to its serial, as a browser that opens mid-turn does.
   */
  async function runPrompt(model: LanguageModel, text: string, options: { lateJoiner?: boolean } = {}) {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const channelName = channelNameFor(process.env.CHANNEL_NAMESPACE, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(channelName).object;

    await object.publish({
      path: shapeKey(seedShape.id),
      mapCreate: { semantics: 'lww', entries: shapeEntries(seedShape) },
    });

    let firstAction: () => void = () => undefined;
    const firstActionSeen = new Promise<void>((resolve) => (firstAction = resolve));
    const { observed, stop } = await observe(realtime, channelName, undefined, firstAction);
    const space = realtime.channels.get(spaceChannelNameFor(channelName));
    await space.presence.subscribe((member) => {
      if (member.clientId === AGENT_CLIENT_ID && member.action !== 'leave') observed.agentSeenInSpace = true;
    });

    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      model,
      taskQueue,
    });
    const running = run();

    const prompt: PromptInput = {
      id: randomUUID(),
      text,
      target: { type: 'shape', shapeId: seedShape.id },
      user: { clientId: 'user-test0001', name: 'Tess' },
    };

    try {
      const handle = await env.client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
        workflowId,
        taskQueue,
        args: [{ canvasId, channelName, idleTimeoutMs: 60_000 }],
        signal: 'prompt',
        signalArgs: [prompt],
      });

      let joiner: { snapshot: StoredConversation; observed: Observed } | undefined;
      const joinerClient = options.lateJoiner ? createRealtimeClient({ key: ablyApiKey }) : undefined;
      if (joinerClient) {
        await firstActionSeen;
        const snapshot = await handle.query<StoredConversation>('conversation');
        joiner = { snapshot, observed: (await observe(joinerClient, channelName, snapshot.serial)).observed };
      }

      await expect
        .poll(() => observed.turns.find((turn) => turn.status !== 'started')?.status, { timeout: 90_000, interval: 200 })
        .toBeDefined();
      await expect
        .poll(async () => (await handle.query<CanvasWorkflowState>('state')).completedTurns, { timeout: 15_000 })
        .toBe(1);

      const state = await handle.query<CanvasWorkflowState>('state');
      const canvas = parseCanvas(await object.get());
      const agentStillInSpace = (await http.channels.get(spaceChannelNameFor(channelName)).presence.get()).items.some(
        (member) => member.clientId === AGENT_CLIENT_ID,
      );

      // A client that opens once the turn is over rewinds to the final serial, and has nothing to catch up on.
      const stored = await handle.query<StoredConversation>('conversation');
      const afterClient = createRealtimeClient({ key: ablyApiKey });
      const after = await observe(afterClient, channelName, stored.serial);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      afterClient.close();
      joinerClient?.close();

      await handle.terminate('test finished');
      return { prompt, observed, state, stored, canvas, agentStillInSpace, joiner, afterCompletion: after.observed };
    } finally {
      stop();
      space.presence.unsubscribe();
      worker.shutdown();
      await running;
    }
  }

  const streamedText = (observed: Observed) =>
    observed.events
      .filter((event) => event.type === 'text-delta')
      .map((event) => event.delta)
      .join('');

  it.skipIf(liveModel)('applies tool calls to LiveObjects and streams the reply', async () => {
    const script: ScriptedStep[] = [
      {
        text: 'On it. ',
        toolCalls: [
          { toolName: 'update_shape', input: { id: seedShape.id, color: RED } },
          { toolName: 'create_shape', input: { kind: 'ellipse', x: 400, y: 300, width: 120, height: 120, color: '#22c55e' } },
          { toolName: 'set_background', input: { color: '#0f172a' } },
          { toolName: 'delete_shape', input: { id: 'missing' } },
        ],
      },
      { text: 'I made the rectangle red and added a green circle.' },
    ];
    const { model, calls } = scriptedModel(script);
    const { prompt, observed, state, stored, canvas, agentStillInSpace, afterCompletion } = await runPrompt(
      model,
      'Make it red and add a circle',
    );

    // The canvas state in LiveObjects holds the agent's changes.
    expect(canvas.background).toBe('#0f172a');
    expect(canvas.shapes).toHaveLength(2);
    expect(canvas.shapes.find((shape) => shape.id === seedShape.id)).toMatchObject({ color: RED, x: 100, y: 100 });
    expect(canvas.shapes.find((shape) => shape.kind === 'ellipse')).toMatchObject({ x: 400, y: 300, color: '#22c55e' });

    // The workflow reported each action through the Temporal plugin.
    expect(observed.actions.map((action) => [action.tool, action.ok])).toEqual([
      ['update_shape', true],
      ['create_shape', true],
      ['set_background', true],
      ['delete_shape', false],
    ]);
    expect(observed.turns.map((turn) => turn.status)).toEqual(['started', 'completed']);

    // The prompt and the streamed reply arrived through AI Transport, tagged with the turn.
    expect(observed.events[0].type).toBe('user-message');
    expect(streamedText(observed)).toBe('On it. I made the rectangle red and added a green circle.');
    const streamHeaders = observed.events.filter((event) => event.type === 'text-delta').map((event) => event.headers);
    expect(new Set(streamHeaders.map((headers) => headers.requestId))).toEqual(new Set([prompt.id]));
    expect(new Set(streamHeaders.map((headers) => headers.step))).toEqual(new Set([0, 1]));

    // The second model step saw the results of the first step's tool calls and the updated canvas.
    expect(calls()).toHaveLength(2);
    const secondCall = JSON.stringify(calls()[1].prompt);
    expect(secondCall).toContain('No shape with id');
    expect(secondCall).toContain(RED);

    // The model is told the canvas in the conversation, in order: before its changes with the
    // request, and after them following the tool results. The system prompt never carries it,
    // so the model cannot take its own edits for the starting point.
    const messagesOf = (call: number) => calls()[call].prompt as { role: string; content: unknown }[];
    const systemOf = (call: number) => JSON.stringify(messagesOf(call).filter((message) => message.role === 'system'));
    expect(systemOf(0)).toBe(systemOf(1));
    expect(systemOf(1)).not.toContain(seedShape.id);
    const firstRequest = JSON.stringify(messagesOf(0).at(-1));
    expect(firstRequest).toContain('before you make any change');
    expect(firstRequest).toContain(seedShape.color);
    const afterTools = JSON.stringify(messagesOf(1).at(-1));
    expect(afterTools).toContain('already includes the 3 changes you just made');
    expect(afterTools).toContain(RED);
    expect(secondCall).toContain('The shape is now:');

    // The agent joined the space for the turn and left afterwards.
    expect(observed.agentSeenInSpace).toBe(true);
    expect(agentStillInSpace).toBe(false);

    // The workflow stored the turn, with the serial of the last message it accounts for.
    expect(state.completedTurns).toBe(1);
    expect(stored.turns).toHaveLength(1);
    expect(stored.turns[0]).toMatchObject({
      id: prompt.id,
      prompt: 'Make it red and add a circle',
      user: { name: 'Tess' },
      target: { type: 'shape', shapeId: seedShape.id },
      replies: ['On it.', 'I made the rectangle red and added a green circle.'],
      status: 'completed',
    });
    expect(stored.turns[0].actions).toEqual(observed.actions);
    expect(stored.serial).toEqual(expect.any(String));

    // Rewinding to that serial delivers nothing new: the stored conversation already has it all.
    // Ably may deliver the message at the serial itself again, here the turn's "completed" status,
    // which is why the feed ignores a message it already has.
    expect(afterCompletion.events).toEqual([]);
    expect(afterCompletion.actions).toEqual([]);
    expect(afterCompletion.turns.filter((turn) => turn.status !== 'completed')).toEqual([]);
    expect(afterCompletion.turns.length).toBeLessThanOrEqual(1);
  });

  it.skipIf(liveModel)('lets a client that opens mid-turn catch up from the stored serial', async () => {
    const finalReply = 'I recoloured the rectangle and then added a circle beside it, as you asked, and everything is in place now.';
    const { model } = scriptedModel(
      [
        {
          text: 'On it. ',
          toolCalls: [
            { toolName: 'update_shape', input: { id: seedShape.id, color: RED } },
            { toolName: 'create_shape', input: { kind: 'ellipse', x: 400, y: 300, width: 120, height: 120, color: '#22c55e' } },
          ],
        },
        { text: finalReply },
      ],
      { chunkDelayInMs: 60 },
    );
    const { observed, stored, joiner } = await runPrompt(model, 'Make it red and add a circle', { lateJoiner: true });
    const { snapshot, observed: joined } = joiner!;

    // When the client loaded, the turn was under way: stored, running, with the first step's reply.
    expect(snapshot.serial).toEqual(expect.any(String));
    expect(snapshot.serial! < stored.serial!).toBe(true);
    expect(snapshot.turns[0]).toMatchObject({ status: 'running', prompt: 'Make it red and add a circle', replies: ['On it.'] });
    expect(snapshot.turns[0].actions.length).toBeGreaterThanOrEqual(1);

    // The rewind delivered the rest and nothing older: no prompt, no first step.
    expect(joined.events.some((event) => event.type === 'user-message')).toBe(false);
    expect(joined.events.some((event) => event.headers.step === 0)).toBe(false);
    expect(streamedText(joined)).toBe(finalReply);
    expect(joined.turns.map((turn) => turn.status)).toEqual(['completed']);

    // Stored plus rewound is the whole turn, the same as a client that was there throughout saw.
    expect(`${replyText(snapshot.turns[0])} ${streamedText(joined)}`).toBe(streamedText(observed));
    const actionIds = new Set([...snapshot.turns[0].actions, ...joined.actions].map((action) => action.toolCallId));
    expect([...actionIds].sort()).toEqual(observed.actions.map((action) => action.toolCallId).sort());
  });

  it.skipIf(liveModel)('retries a failed model step and marks the retry for clients', async () => {
    const { model } = scriptedModel([
      { failAfterText: 'This attempt will not ' },
      { toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
      { text: 'Done.' },
    ]);
    const { observed, canvas } = await runPrompt(model, 'Make it red');

    expect(canvas.shapes).toHaveLength(1);
    expect(canvas.shapes[0].color).toBe(RED);
    expect(observed.turns.at(-1)?.status).toBe('completed');

    // Step 0 ran twice. Clients can tell the attempts apart, and the retry reuses the message id.
    const stepZero = observed.events.filter((event) => event.headers.step === 0 && event.headers.attempt !== undefined);
    expect(new Set(stepZero.map((event) => event.headers.attempt))).toEqual(new Set([1, 2]));
    const starts = stepZero.filter((event) => event.type === 'start');
    expect(starts).toHaveLength(2);
    expect(starts[0].messageId).toBe(starts[1].messageId);
    expect(stepZero.some((event) => event.type === 'abort' && event.headers.attempt === 2)).toBe(true);
  });

  it.skipIf(!liveModel)('applies a relative change once, and does not redo it when it sees the result', async () => {
    const model = gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL);
    const { observed, canvas } = await runPrompt(model, 'Make it twice as big');

    expect(observed.turns.at(-1)?.status).toBe('completed');
    expect(canvas.shapes.find((shape) => shape.id === seedShape.id)).toMatchObject({ width: 320, height: 200 });
    expect(observed.actions.filter((action) => action.ok)).toHaveLength(1);
    expect(streamedText(observed)).not.toMatch(/error|mistake|apolog|already/i);
  });

  it.skipIf(!liveModel)('knows the shapes it just added are its own', async () => {
    const model = gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL);
    const { observed, canvas } = await runPrompt(model, 'Draw a simple dog next to it');

    expect(observed.turns.at(-1)?.status).toBe('completed');
    expect(canvas.shapes.length).toBeGreaterThan(3);
    expect(streamedText(observed)).not.toMatch(/already (a dog|drawn|on the canvas|there)|there's already/i);
  });

  it.skipIf(!liveModel)('changes a shape with the real model', async () => {
    const { observed, canvas } = await runPrompt(gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL), 'Make this shape red.');

    expect(observed.turns.at(-1)?.status).toBe('completed');
    const shape = canvas.shapes.find((candidate) => candidate.id === seedShape.id);
    expect(shape?.color).toMatch(/^#(ef4444|ff0000|dc2626|e11d48|f00000)$/);
    expect(streamedText(observed).length).toBeGreaterThan(0);
  });
});
