/**
 * End to end, minus the browser: a real Temporal test server, a real worker, and a real Ably app.
 * Only the model is scripted, so the run is deterministic. `pnpm test:live` swaps in the real
 * model through the AI Gateway.
 */
import { deviceKey } from '../../shared/people';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { gateway } from '@ai-sdk/gateway';
import { createHttpClient, createRealtimeClient, type InboundMessage } from '@ably/pubsub-server';
import { LiveObjects } from '@ably/pubsub-server/liveobjects';
import { vercelDecoder } from '@ably/ai-transport/vercel';
import type { LanguageModel } from 'ai';
import { DEFAULT_MODEL } from '../../shared/models.js';
import { shapeEntries } from '../../shared/agent-actions.js';
import { agentKey, lineFromEndpoints, parseAgents, parseCanvas, type Shape, shapeKey } from '../../shared/canvas.js';
import {
  ACTION_MESSAGE_NAME,
  CANVAS_WORKFLOW_TYPE,
  channelNameFor,
  TURN_MESSAGE_NAME,
  spaceChannelNameFor,
  agentWorkflowId,
  workflowIdForCanvas,
} from '../../shared/config.js';
import { replyText } from '../../shared/conversation.js';
import type { ActionEvent, PromptInput, StoredConversation, StreamHeaders, TurnEvent } from '../../shared/protocol.js';
import { createCanvasWorker } from '../../worker/create-worker.js';
import type { AgentWorkflowState, CanvasWorkflowState } from '../../worker/workflows.js';
import { ablyApiKey, liveModel, temporalCliPath } from '../support/env.js';
import { SUGGEST_WORKFLOW_TYPE } from '../../shared/suggestions.js';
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
    const observed: Observed = { events: [], actions: [], turns: [] };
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
  async function runPrompt(model: LanguageModel, text: string, options: { lateJoiner?: boolean; user?: PromptInput['user']; leavesMidTurn?: PromptInput['user']; stays?: PromptInput['user'] & { deviceId?: string }; devices?: Record<string, string>; onFirstAction?: (observed: Observed) => void } = {}) {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const channelName = channelNameFor(process.env.CHANNEL_NAMESPACE, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(channelName).object;

    await object.publish({
      path: shapeKey(seedShape.id),
      mapCreate: { semantics: 'lww', entries: shapeEntries(seedShape) },
    });

    // What a browser with notifications on keeps on the canvas: its device id, under its client id.
    for (const [clientId, deviceId] of Object.entries(options.devices ?? {})) {
      await object.publish({ objectId: 'root', mapSet: { key: deviceKey(clientId), value: { string: deviceId } } });
    }

    let firstAction: () => void = () => undefined;
    const firstActionSeen = new Promise<void>((resolve) => (firstAction = resolve));
    const { observed, stop } = await observe(realtime, channelName, undefined, firstAction);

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
      target: { type: 'shapes', shapeIds: [seedShape.id] },
      user: options.user ?? { clientId: 'user-test0001', name: 'Tess' },
    };

    // Someone who is on the canvas when the turn begins: in the presence set of the canvas's space.
    // They leave when the agent's first change lands.
    const leaver = options.leavesMidTurn;
    const leaverClient = leaver ? createRealtimeClient({ key: ablyApiKey, clientId: leaver.clientId }) : undefined;
    const leaverPresence = leaverClient?.channels.get(spaceChannelNameFor(channelName)).presence;
    await leaverPresence?.enter({ profileUpdate: { id: 'p1', current: { name: leaver!.name } } });
    void firstActionSeen.then(() => leaverPresence?.leave());
    // Someone who is on the canvas for the whole turn. A browser that is registered for
    // notifications says in its profile which device it is.
    const stayer = options.stays;
    const stayerClient = stayer ? createRealtimeClient({ key: ablyApiKey, clientId: stayer.clientId }) : undefined;
    await stayerClient?.channels
      .get(spaceChannelNameFor(channelName))
      .presence.enter({ profileUpdate: { id: 'p2', current: { name: stayer!.name, ...(stayer!.deviceId ? { deviceId: stayer!.deviceId } : {}) } } });
    void firstActionSeen.then(() => options.onFirstAction?.(observed));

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

      // A client that opens once the turn is over rewinds to the final serial, and has nothing to catch up on.
      const stored = await handle.query<StoredConversation>('conversation');
      const afterClient = createRealtimeClient({ key: ablyApiKey });
      const after = await observe(afterClient, channelName, stored.serial);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      afterClient.close();
      joinerClient?.close();
      leaverClient?.close();
      stayerClient?.close();

      await handle.terminate('test finished');
      return { prompt, observed, state, stored, canvas, joiner, afterCompletion: after.observed };
    } finally {
      stop();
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
    const { prompt, observed, state, stored, canvas, afterCompletion } = await runPrompt(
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

    // The workflow stored the turn, with the serial of the last message it accounts for.
    expect(state.completedTurns).toBe(1);
    expect(stored.turns).toHaveLength(1);
    expect(stored.turns[0]).toMatchObject({
      id: prompt.id,
      prompt: 'Make it red and add a circle',
      user: { name: 'Tess' },
      target: { type: 'shapes', shapeIds: [seedShape.id] },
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

  it.skipIf(liveModel)('suggests agents to add from what is on the canvas', async () => {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const canvasChannelName = channelNameFor(process.env.CHANNEL_NAMESPACE, workflowIdForCanvas(canvasId));
    const taskQueue = `test-${canvasId}`;
    await http.channels.get(canvasChannelName).object.publish({
      path: shapeKey(seedShape.id),
      mapCreate: { semantics: 'lww', entries: shapeEntries(seedShape) },
    });

    const answer = JSON.stringify([
      { name: 'Pixel', job: 'This name is taken.' },
      { name: 'Painter', job: 'Paint the blue rectangle a new colour every time someone moves it.' },
      { name: 'Framer', job: 'Draw a frame around the blue rectangle and keep it there.' },
    ]);
    const { model, calls } = scriptedModel([{ text: `Here are some ideas:\n${answer}` }]);
    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      model,
      taskQueue,
    });
    const running = run();
    try {
      const suggestions = await env.client.workflow.execute(SUGGEST_WORKFLOW_TYPE, {
        workflowId: `suggest-${canvasId}`,
        taskQueue,
        args: [{ canvasChannelName, takenNames: ['Pixel'], point: { x: 300, y: 300 } }],
      });
      expect(suggestions).toEqual([
        { name: 'Painter', job: 'Paint the blue rectangle a new colour every time someone moves it.' },
        { name: 'Framer', job: 'Draw a frame around the blue rectangle and keep it there.' },
      ]);
      // The model was shown the canvas as it is, read by the workflow, and the names it may not use.
      const asked = JSON.stringify(calls()[0].prompt);
      expect(asked).toContain(seedShape.id);
      expect(asked).toContain('Names that are taken: Pixel.');
    } finally {
      worker.shutdown();
      await running;
    }
  });

  it.skipIf(liveModel)('applies each tool call as it arrives, while the model is still writing the rest', async () => {
    const square = (x: number) => ({ toolName: 'create_shape', input: { kind: 'rectangle', x, y: 400, width: 80, height: 80, color: RED } });
    // The model is slow, so there is time between one call and the next.
    const { model } = scriptedModel([{ text: 'Drawing four squares. ', toolCalls: [square(100), square(300), square(500), square(700)] }, { text: 'Four squares are drawn.' }], { chunkDelayInMs: 400 });
    // What had come down the agent's stream when its first change landed on the canvas.
    let streamedAtFirstAction: string[] = [];
    const { stored, canvas } = await runPrompt(model, 'Draw four squares', {
      onFirstAction: (observed) => {
        streamedAtFirstAction = observed.events.filter((event) => event.headers.step === 0).map((event) => event.type);
      },
    });

    // The first square was on the canvas before the step had finished streaming.
    expect(streamedAtFirstAction.length).toBeGreaterThan(0);
    expect(streamedAtFirstAction).not.toContain('finish');
    // Each call was applied once, in the model's order.
    expect(stored.turns[0].actions.map((action) => action.ok)).toEqual([true, true, true, true]);
    expect(canvas.shapes.filter((shape) => shape.color === RED).map((shape) => shape.x)).toEqual([100, 300, 500, 700]);
    expect(stored.turns[0].status).toBe('completed');
  });

  it.skipIf(liveModel)('goes on from what a step had done when the step fails part of the way through', async () => {
    const square = (x: number) => ({ toolName: 'create_shape', input: { kind: 'rectangle', x, y: 400, width: 80, height: 80, color: RED } });
    const { model, calls } = scriptedModel([
      // Two squares are drawn, and then the model call drops.
      { text: 'Drawing three squares. ', toolCalls: [square(100), square(300)], thenFail: true },
      { text: 'And the third. ', toolCalls: [square(500)] },
      { text: 'Three squares are drawn.' },
    ]);
    const { stored, canvas, observed } = await runPrompt(model, 'Draw three squares');

    // The step was not run again, so the first two squares were not drawn twice.
    expect(calls()).toHaveLength(3);
    expect(canvas.shapes.filter((shape) => shape.color === RED).map((shape) => shape.x)).toEqual([100, 300, 500]);
    expect(stored.turns[0].status).toBe('completed');
    expect(observed.turns.at(-1)?.status).toBe('completed');
    // The model was shown the calls it had made and what came of them, and went on from there.
    const next = JSON.stringify(calls()[1].prompt);
    expect(next).toContain('"toolName":"create_shape"');
    expect(next).toContain('Done. Created');
  });

  it.skipIf(liveModel)('lets the model correct a tool call that was refused for not fitting the tool', async () => {
    const { model, calls } = scriptedModel([
      // "red" is not a hex colour, so the call is refused before the workflow sees it.
      { text: 'Making it red. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: 'red' } }] },
      { text: 'With a hex colour this time. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
      { text: 'The rectangle is red.' },
    ]);
    const { observed, stored, canvas } = await runPrompt(model, 'Make this red');

    // The turn went on after the refusal, and the corrected call was applied.
    expect(calls()).toHaveLength(3);
    expect(canvas.shapes.find((shape) => shape.id === seedShape.id)?.color).toBe(RED);
    expect(observed.turns.at(-1)?.status).toBe('completed');
    expect(stored.turns[0].actions.map((action) => action.ok)).toEqual([true]);
    // The model was shown the refusal before it tried again.
    expect(JSON.stringify(calls()[1].prompt)).toContain('Invalid input for tool update_shape');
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

    // When the client loaded, the turn was under way: stored and running, with the action that had
    // just landed. The first step was still streaming, so its reply was not stored yet.
    expect(snapshot.serial).toEqual(expect.any(String));
    expect(snapshot.serial! < stored.serial!).toBe(true);
    expect(snapshot.turns[0]).toMatchObject({ status: 'running', prompt: 'Make it red and add a circle' });
    expect(snapshot.turns[0].actions.length).toBeGreaterThanOrEqual(1);

    // The rewind delivered the step that was streaming from its start, and nothing older: no prompt.
    expect(joined.events.some((event) => event.type === 'user-message')).toBe(false);
    expect(streamedText(joined).endsWith(finalReply)).toBe(true);
    expect(joined.turns.map((turn) => turn.status)).toEqual(['completed']);

    // Stored plus rewound is the whole turn, the same as a client that was there throughout saw.
    const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');
    expect(words(`${replyText(snapshot.turns[0])} ${streamedText(joined)}`)).toBe(words(streamedText(observed)));
    const actionIds = new Set([...snapshot.turns[0].actions, ...joined.actions].map((action) => action.toolCallId));
    expect([...actionIds].sort()).toEqual(observed.actions.map((action) => action.toolCallId).sort());
  });

  it.skipIf(liveModel)('runs an agent on the canvas as a child workflow with its own chat and a sprite', async () => {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const template = process.env.CHANNEL_NAMESPACE;
    const canvasChannelName = channelNameFor(template, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(canvasChannelName).object;
    const agent = { id: 'ag3nt001', name: 'Pixel', x: 600, y: 400, color: '#8b5cf6', model: 'anthropic/claude-haiku-5.5' };
    const childId = agentWorkflowId(canvasId, agent.id);
    const agentChannelName = channelNameFor(template, childId);

    // The browser creates the shape and the agent's sprite in LiveObjects before it asks for the agent.
    await object.publish({ path: shapeKey(seedShape.id), mapCreate: { semantics: 'lww', entries: shapeEntries(seedShape) } });
    await object.publish({
      path: agentKey(agent.id),
      mapCreate: {
        semantics: 'lww',
        entries: {
          name: { data: { string: agent.name } },
          x: { data: { number: agent.x } },
          y: { data: { number: agent.y } },
          color: { data: { string: agent.color } },
          status: { data: { string: 'thinking' } },
          statusText: { data: { string: 'Starting' } },
        },
      },
    });

    // Record every state the sprite passes through.
    const sprite: string[] = [];
    const spriteClient = createRealtimeClient({ key: ablyApiKey, plugins: { LiveObjects } });
    const spriteChannel = spriteClient.channels.get(canvasChannelName, { modes: ['OBJECT_SUBSCRIBE'] });
    const root = await spriteChannel.object.get();
    root.subscribe(() => {
      const [actor] = parseAgents(root.compact());
      if (!actor) return sprite.push('removed');
      const entry = `${actor.status}|${actor.statusText}|${actor.x},${actor.y}`;
      if (sprite.at(-1) !== entry) sprite.push(entry);
    });

    const chat = await observe(realtime, agentChannelName);
    const canvasChat = await observe(realtime, canvasChannelName);
    const { model, calls } = scriptedModel([
      // Before it starts on its job, the agent studies the canvas.
      { text: 'There is one blue rectangle at x=100, y=100. My job needs it red.' },
      { text: 'Recolouring it now. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
      { text: 'The rectangle is red.' },
      // After a message, the agent restates its job as a standing goal.
      { text: '{"watch": true, "goal": "Every rectangle on the canvas is red."}' },
      { text: 'Nothing more to do.' },
      { text: '{"watch": true, "goal": "Every rectangle on the canvas is red."}' },
    ]);
    // Which model each model call asked the worker for.
    const modelsAsked: (string | undefined)[] = [];
    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      model: (modelId) => {
        modelsAsked.push(modelId);
        return model;
      },
      taskQueue,
    });
    const running = run();
    const user = { clientId: 'user-test0001', name: 'Tess' };
    const job: PromptInput = { id: randomUUID(), text: 'Keep every rectangle red.', target: { type: 'point', x: agent.x, y: agent.y }, user };

    try {
      // Adding an agent signals the canvas's workflow, which starts the agent as a child.
      const parent = await env.client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
        workflowId,
        taskQueue,
        args: [{ canvasId, channelName: canvasChannelName, channelTemplate: template }],
        signal: 'addAgent',
        signalArgs: [{ agent, job }],
      });
      const child = env.client.workflow.getHandle(childId);
      const childState = async () => child.query<AgentWorkflowState>('state').catch(() => undefined);

      // The job is the agent's first message, and it acts on it.
      await expect.poll(async () => (await childState())?.completedTurns, { timeout: 60_000, interval: 250 }).toBe(1);
      const afterJob = (await childState())!;
      expect(afterJob).toMatchObject({ agentId: agent.id, name: 'Pixel', channelName: agentChannelName });
      expect(afterJob.conversation.turns[0]).toMatchObject({
        prompt: job.text,
        status: 'completed',
        replies: ['Recolouring it now.', 'The rectangle is red.'],
      });
      expect(parseCanvas(await object.get()).shapes[0].color).toBe(RED);
      expect(JSON.stringify(calls()[0].prompt)).toContain('You are Pixel');
      // It studied the canvas first, and what it made of it went with the job into its first step.
      expect(JSON.stringify(calls()[0].prompt)).toContain('study the canvas as it is');
      const firstStep = JSON.stringify(calls()[1].prompt);
      expect(firstStep).toContain('There is one blue rectangle at x=100, y=100. My job needs it red.');
      expect(firstStep).toContain('has just added you to the canvas');

      // It worked out what to keep true, and says so on its sprite for people to see.
      await expect.poll(async () => (await childState())?.goal, { timeout: 30_000, interval: 250 }).toEqual({
        watch: true,
        goal: 'Every rectangle on the canvas is red.',
      });
      await expect.poll(async () => parseAgents(await object.get())[0]?.goal, { timeout: 15_000, interval: 250 }).toBe(
        'Every rectangle on the canvas is red.',
      );

      // Its chat went to its own channel, and none of it to the canvas's channel.
      expect(streamedText(chat.observed)).toBe('Recolouring it now. The rectangle is red.');
      expect(chat.observed.actions.map((action) => action.tool)).toEqual(['update_shape']);
      expect(chat.observed.turns.map((turn) => turn.status)).toEqual(['started', 'completed']);
      expect(canvasChat.observed.events).toEqual([]);
      expect(canvasChat.observed.turns).toEqual([]);

      // The sprite said what the agent was doing, walked to the rectangle, and went back to idle.
      const statuses = sprite.map((entry) => entry.split('|').slice(0, 2).join('|'));
      expect(statuses).toEqual(expect.arrayContaining(['thinking|Reading the canvas', 'thinking|Thinking', 'working|Recolouring the rectangle']));
      expect(sprite.at(-1)).toMatch(/^idle\|\|/);
      expect(sprite.at(-1)).not.toContain(`${agent.x},${agent.y}`);

      // Every model call so far used the model the agent was added with, the goal included.
      expect(afterJob.model).toBe('anthropic/claude-haiku-5.5');
      await expect.poll(() => modelsAsked.length, { timeout: 30_000 }).toBe(4);
      expect(new Set(modelsAsked)).toEqual(new Set(['anthropic/claude-haiku-5.5']));

      // Its model is changed, and its next turn uses the new one.
      await child.signal('setModel', 'anthropic/claude-opus-5.5');

      // The canvas's workflow knows its agents, and a later message goes straight to the agent.
      expect((await parent.query<CanvasWorkflowState>('state')).agents).toEqual([
        { id: agent.id, name: 'Pixel', workflowId: childId, channelName: agentChannelName },
      ]);
      // The canvas has one watch on it, which the canvas's workflow holds, and the agent's does not.
      const watches = async (handle: typeof parent | typeof child) =>
        ((await handle.describe()).raw.pendingActivities ?? []).filter((activity) => activity.activityType?.name === 'watchCanvas').length;
      expect(await watches(parent)).toBe(1);
      expect(await watches(child)).toBe(0);
      await child.signal('prompt', { id: randomUUID(), text: 'Anything else?', target: { type: 'canvas' }, user });
      await expect.poll(async () => (await childState())?.completedTurns, { timeout: 60_000, interval: 250 }).toBe(2);
      // The job stays in what the model is shown.
      expect(JSON.stringify(calls()[4].prompt)).toContain('Keep every rectangle red.');
      expect(modelsAsked[4]).toBe('anthropic/claude-opus-5.5');
      expect((await childState())!.model).toBe('anthropic/claude-opus-5.5');

      // The canvas's own agent has its own model, set the same way.
      await parent.signal('setModel', 'anthropic/claude-sonnet-5.5');
      await expect.poll(async () => (await parent.query<CanvasWorkflowState>('state')).model).toBe('anthropic/claude-sonnet-5.5');

      // Removing the agent cancels its workflow and takes its sprite off the canvas.
      await parent.signal('removeAgent', agent.id);
      await expect.poll(async () => (await child.describe()).status.name, { timeout: 30_000, interval: 250 }).toBe('CANCELLED');
      await expect.poll(async () => parseAgents(await object.get()).length, { timeout: 15_000, interval: 250 }).toBe(0);
      expect((await parent.query<CanvasWorkflowState>('state')).agents).toEqual([]);
      // With no agent left to tell, the canvas is not watched.
      await expect.poll(() => watches(parent), { timeout: 30_000, interval: 250 }).toBe(0);
      await parent.terminate('test finished');
    } finally {
      chat.stop();
      canvasChat.stop();
      spriteClient.close();
      worker.shutdown();
      await running;
    }
  });

  /** A canvas with one agent on it, a worker, and what the agent's chat channel carries. */
  async function canvasWithAgent(
    model: LanguageModel,
    jobText: string,
    alreadyThere: Shape[] = [],
    /** Where the agent is put. People put agents on an empty spot, away from what is there. */
    standsAt: { x: number; y: number } = { x: 600, y: 400 },
    /** Who gives the agent its job. */
    user: PromptInput['user'] = { clientId: 'user-test0001', name: 'Tess' },
    /** What browsers with the bell on keep on the canvas: a device id for each client id. */
    devices: Record<string, string> = {},
  ) {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const template = process.env.CHANNEL_NAMESPACE;
    const canvasChannelName = channelNameFor(template, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(canvasChannelName).object;
    const agent = { id: 'ag3nt001', name: 'Pixel', ...standsAt, color: '#8b5cf6' };
    const childId = agentWorkflowId(canvasId, agent.id);

    for (const [clientId, deviceId] of Object.entries(devices)) {
      await object.publish({ objectId: 'root', mapSet: { key: deviceKey(clientId), value: { string: deviceId } } });
    }
    await object.publish({
      path: agentKey(agent.id),
      mapCreate: {
        semantics: 'lww',
        entries: {
          name: { data: { string: agent.name } },
          x: { data: { number: agent.x } },
          y: { data: { number: agent.y } },
          color: { data: { string: agent.color } },
          status: { data: { string: 'thinking' } },
          statusText: { data: { string: 'Starting' } },
        },
      },
    });
    // What is on the canvas before the agent is added.
    for (const shape of alreadyThere) {
      await object.publish({ path: shapeKey(shape.id), mapCreate: { semantics: 'lww', entries: shapeEntries(shape) } });
    }
    const chat = await observe(realtime, channelNameFor(template, childId));
    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      model,
      taskQueue,
    });
    const running = run();
    const job: PromptInput = { id: randomUUID(), text: jobText, target: { type: 'point', x: agent.x, y: agent.y }, user };
    const parent = await env.client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
      workflowId,
      taskQueue,
      args: [{ canvasId, channelName: canvasChannelName, channelTemplate: template }],
      signal: 'addAgent',
      signalArgs: [{ agent, job }],
    });
    const child = env.client.workflow.getHandle(childId);
    const childState = async () => child.query<AgentWorkflowState>('state').catch(() => undefined);
    const turnsDone = async (count: number) =>
      expect.poll(async () => (await childState())?.completedTurns, { timeout: 90_000, interval: 250 }).toBe(count);

    return {
      canvasId,
      canvasChannelName,
      object,
      chat: chat.observed,
      parent,
      childState,
      turnsDone,
      /**
       * A person adds a shape. Nobody tells the agent: it is watching the canvas's LiveObjects
       * state itself, and hears of the change that way.
       */
      async personAdds(shape: Shape) {
        await object.publish({ path: shapeKey(shape.id), mapCreate: { semantics: 'lww', entries: shapeEntries(shape) } });
      },
      async stop() {
        chat.stop();
        await parent.terminate('test finished').catch(() => undefined);
        await child.terminate('test finished').catch(() => undefined);
        worker.shutdown();
        await running;
      },
    };
  }

  /** A job that ends with the agent telling Tess it is done. */
  const notifyScript = (): ScriptedStep[] => [
    { text: 'The canvas is empty.' },
    {
      text: 'Drawing it. ',
      toolCalls: [
        { toolName: 'create_shape', input: { kind: 'rectangle', x: 100, y: 100, width: 100, height: 100, color: RED } },
        { toolName: 'notify_person', input: { name: 'tess', message: 'Your red square is on the canvas.' } },
      ],
    },
    { text: 'The square is drawn.' },
    { text: '{"watch": false, "goal": ""}' },
  ];
  // Tess has the bell on: her browser keeps its device on the canvas.
  const tess = { clientId: `user-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: 'Tess' };
  const tessDevices = { [tess.clientId]: 'device-test-0001' };

  it.skipIf(liveModel)('sends a push notification to someone who has left the canvas', async () => {
    const { model, calls } = scriptedModel(notifyScript());
    // Tess gives the agent its job, and is not in the canvas's presence set.
    const setup = await canvasWithAgent(model, 'Draw a red square and tell me when it is done.', [], undefined, tess, tessDevices);
    try {
      await setup.turnsDone(1);
      const state = (await setup.childState())!;
      const turn = state.conversation.turns[0];
      expect(turn.actions.map((action) => [action.tool, action.ok])).toEqual([
        ['create_shape', true],
        ['notify_person', true],
      ]);
      expect(turn.actions[1].summary).toBe('Notified Tess: Your red square is on the canvas.');
      // Everyone following the chat sees who was told what.
      expect(setup.chat.actions.map((action) => action.tool)).toContain('notify_person');
      // The agent was told that Tess cannot see what it does.
      expect(JSON.stringify(calls()[1].prompt)).toContain('not on the canvas right now: Tess');
      // How to reach her browser stays with the agent, out of the chat everyone reads.
      expect(turn.user).toEqual(tess);
      // The model is told the outcome.
      expect(JSON.stringify(calls()[2].prompt)).toContain('Notified Tess');
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(liveModel)('tells someone who has left how their request went, when the agent does not', async () => {
    const { model, calls } = scriptedModel([
      { text: 'The canvas is empty.' },
      { text: 'Drawing it. ', toolCalls: [{ toolName: 'create_shape', input: { kind: 'rectangle', x: 100, y: 100, width: 100, height: 100, color: RED } }] },
      { text: 'The square is drawn.' },
      { text: '{"watch": false, "goal": ""}' },
    ]);
    // Tess gives the agent its job, and is not in the canvas's presence set. The agent never calls notify_person.
    const setup = await canvasWithAgent(model, 'Draw a red square.', [], undefined, tess, tessDevices);
    try {
      await setup.turnsDone(1);
      const turn = (await setup.childState())!.conversation.turns[0];
      expect(turn.actions.map((action) => [action.tool, action.ok, action.summary])).toEqual([
        ['create_shape', true, expect.any(String)],
        ['notify_person', true, 'Notified Tess: The square is drawn.'],
      ]);
      expect(setup.chat.actions.map((action) => action.tool)).toContain('notify_person');
      // After its change, the agent was told again who is on the canvas and who is not.
      expect(JSON.stringify(calls()[2].prompt)).toContain('not on the canvas now, and so see nothing you do or say: Tess');
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(liveModel)('goes by the bell as it stands when a turn ends', async () => {
    const { model } = scriptedModel([
      { text: 'The canvas is empty.' },
      { text: 'Drawing it. ', toolCalls: [{ toolName: 'create_shape', input: { kind: 'rectangle', x: 100, y: 100, width: 100, height: 100, color: RED } }] },
      { text: 'The square is drawn.' },
      { text: '{"watch": false, "goal": ""}' },
      { text: 'Nothing more to do.' },
      { text: '{"watch": false, "goal": ""}' },
      { text: 'Still nothing to do.' },
      { text: '{"watch": false, "goal": ""}' },
    ]);
    const setup = await canvasWithAgent(model, 'Draw a red square.', [], undefined, tess, tessDevices);
    const ask = (text: string) =>
      env.client.workflow
        .getHandle(agentWorkflowId(setup.canvasId, 'ag3nt001'))
        .signal('prompt', { id: randomUUID(), text, target: { type: 'canvas' }, user: tess } satisfies PromptInput);
    const notified = async (turn: number) =>
      (await setup.childState())!.conversation.turns[turn].actions.filter((action) => action.tool === 'notify_person').map((action) => action.summary);
    try {
      // The bell is on, and Tess is not on the canvas.
      await setup.turnsDone(1);
      expect(await notified(0)).toEqual(['Notified Tess: The square is drawn.']);

      // She turns the bell off: her browser takes its device off the canvas.
      await setup.object.publish({ objectId: 'root', mapRemove: { key: deviceKey(tess.clientId) } });
      await ask('Anything else?');
      await setup.turnsDone(2);
      expect(await notified(1)).toEqual([]);

      // And on again.
      await setup.object.publish({ objectId: 'root', mapSet: { key: deviceKey(tess.clientId), value: { string: 'device-test-0001' } } });
      await ask('And now?');
      await setup.turnsDone(3);
      expect(await notified(2)).toEqual(['Notified Tess: Still nothing to do.']);
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(liveModel)('has the canvas\'s own agent tell someone who has left how their request went', async () => {
    const { model } = scriptedModel([
      { text: 'Making it red. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
      { text: 'The rectangle is red.' },
    ]);
    // Tess asks, and is not in the canvas's presence set.
    const { stored, observed } = await runPrompt(model, 'Make this red', { user: { clientId: 'user-test0002', name: 'Tess' }, devices: { 'user-test0002': 'device-test-0002' } });
    expect(stored.turns[0].actions.map((action) => [action.tool, action.ok, action.summary])).toEqual([
      ['update_shape', true, expect.any(String)],
      ['notify_person', true, 'Notified Tess: The rectangle is red.'],
    ]);
    expect(observed.actions.map((action) => action.tool)).toContain('notify_person');
    // How to reach her browser stays out of the chat everyone reads.
    expect(stored.turns[0].user).toEqual({ clientId: 'user-test0002', name: 'Tess' });
  });

  it.skipIf(liveModel)('reaches someone who turned notifications on after they asked, through the device kept on the canvas', async () => {
    const { model } = scriptedModel([
      { text: 'Making it red. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
      { text: 'The rectangle is red.' },
    ]);
    // Tess asks with notifications off, so her request says nothing of a device. Her browser has
    // put one on the canvas since, and she is not in the canvas's presence set.
    const tess = { clientId: `user-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: 'Tess' };
    const { stored } = await runPrompt(model, 'Make this red', { user: tess, devices: { [tess.clientId]: 'device-test-0004' } });
    expect(stored.turns[0].actions.map((action) => [action.tool, action.ok, action.summary])).toEqual([
      ['update_shape', true, expect.any(String)],
      ['notify_person', true, 'Notified Tess: The rectangle is red.'],
    ]);
  });

  it.skipIf(liveModel)('leaves a shared device alone while someone else is on the canvas on it', async () => {
    const script = () =>
      scriptedModel([
        { text: 'Making it red. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
        { text: 'The rectangle is red.' },
      ]).model;
    const id = () => `user-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const notified = (stored: StoredConversation) => stored.turns[0].actions.filter((action) => action.tool === 'notify_person').map((action) => action.summary);
    // Tess and Omar use one browser. Tess has the bell on, asks, and leaves. Omar's bell is off.
    const tess = { clientId: id(), name: 'Tess' };
    const omar = { clientId: id(), name: 'Omar' };
    const devices = { [tess.clientId]: 'device-test-0005' };

    // Omar is on the canvas at that browser: the device is not notified.
    const withOmar = await runPrompt(script(), 'Make this red', { user: tess, devices, stays: { ...omar, deviceId: 'device-test-0005' } });
    expect(notified(withOmar.stored)).toEqual([]);

    // Someone is on the canvas at another browser: the shared device is notified, for Tess.
    const withAnother = await runPrompt(script(), 'Make this red', { user: tess, devices, stays: { ...omar, deviceId: 'device-test-0006' } });
    expect(notified(withAnother.stored)).toEqual(['Notified Tess: The rectangle is red.']);
  });

  it.skipIf(liveModel)('tells someone who was on the canvas when a turn began, and left during it, how it went', async () => {
    // The second step is slow, so the turn is still running when the person leaves.
    const { model } = scriptedModel(
      [
        { text: 'Making it red. ', toolCalls: [{ toolName: 'update_shape', input: { id: seedShape.id, color: RED } }] },
        { text: 'The rectangle is now red, as asked, and nothing else on the canvas has been changed at all.' },
      ],
      { chunkDelayInMs: 200 },
    );
    // Ravi did not ask for anything: he was only on the canvas, with the bell on. Tess asked, with it off.
    const ravi = { clientId: `user-${randomUUID().replace(/-/g, '').slice(0, 12)}`, name: 'Ravi' };
    const { stored } = await runPrompt(model, 'Make this red', { leavesMidTurn: ravi, devices: { [ravi.clientId]: 'device-test-0003' } });
    expect(stored.turns[0].actions.map((action) => [action.tool, action.summary])).toEqual([
      ['update_shape', expect.any(String)],
      ['notify_person', 'Notified Ravi: The rectangle is now red, as asked, and nothing else on the canvas has been changed at all.'],
    ]);
  });

  it.skipIf(!liveModel)('notifies the person who gave it a job once it is done, when they have left the canvas (real model)', async () => {
    const setup = await canvasWithAgent(
      gateway(DEFAULT_MODEL),
      'Draw one red square near you. I am closing the canvas now, so let me know when it is done.',
      [],
      undefined,
      tess,
      tessDevices,
    );
    try {
      await setup.turnsDone(1);
      const turn = (await setup.childState())!.conversation.turns[0];
      const notified = turn.actions.filter((action) => action.tool === 'notify_person');
      expect(notified).toHaveLength(1);
      expect(notified[0]).toMatchObject({ ok: true });
      expect(notified[0].summary).toMatch(/^Notified Tess: /);
      expect(parseCanvas(await setup.object.get()).shapes.length).toBeGreaterThan(0);
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(liveModel)('does not send a push notification to someone who is on the canvas, or cannot be reached', async () => {
    const { model, calls } = scriptedModel([
      ...notifyScript(),
      // Omar asks next. He has left the canvas, and never turned notifications on.
      { text: 'Telling Omar. ', toolCalls: [{ toolName: 'notify_person', input: { name: 'Omar', message: 'Done.' } }] },
      { text: 'I could not reach Omar.' },
      { text: '{"watch": false, "goal": ""}' },
    ]);
    // Tess is in the canvas's space, as her browser would be with the canvas open.
    const tessBrowser = createRealtimeClient({ key: ablyApiKey, clientId: tess.clientId });
    const setup = await canvasWithAgent(model, 'Draw a red square and tell me when it is done.', [], undefined, tess, tessDevices);
    try {
      await tessBrowser.channels
        .get(`${setup.canvasChannelName}::$space`)
        .presence.enter({ profileUpdate: { id: randomUUID(), current: { name: 'Tess' } } });
      await setup.turnsDone(1);
      const first = (await setup.childState())!.conversation.turns[0];
      expect(first.actions[1]).toMatchObject({ tool: 'notify_person', ok: true, summary: 'Tess is on the canvas, so no notification was sent' });

      await env.client.workflow.getHandle(agentWorkflowId(setup.canvasId, 'ag3nt001')).signal('prompt', {
        id: randomUUID(),
        text: 'Tell me when you are done.',
        target: { type: 'canvas' },
        user: { clientId: 'user-omar00000001', name: 'Omar' },
      } satisfies PromptInput);
      await setup.turnsDone(2);
      const second = (await setup.childState())!.conversation.turns[1];
      expect(second.actions[0]).toMatchObject({ tool: 'notify_person', ok: false });
      expect(second.actions[0].summary).toContain('has not turned on notifications');
      // By then the agent knew Tess was there and Omar was not.
      const system = JSON.stringify(calls()[4].prompt);
      expect(system).toContain('People on the canvas right now: Tess');
      expect(system).toContain('not on the canvas right now: Omar');
    } finally {
      tessBrowser.close();
      await setup.stop();
    }
  });

  const blueTriangle: Shape = { ...seedShape, id: 'tri00001', kind: 'triangle', x: 500, y: 100, width: 140, height: 120 };
  const redSquare: Shape = { ...seedShape, id: 'sqr00001', x: 800, y: 300, color: RED };

  it.skipIf(liveModel)('lets an agent act on a canvas change it cares about, and ignore one it does not', async () => {
    const { model, calls } = scriptedModel([
      { text: 'The canvas is empty. There are no blue triangles yet.' },
      { text: 'I will watch for blue triangles.' },
      { text: '{"watch": true, "goal": "Every blue triangle on the canvas is in the bottom left corner."}' },
      // A blue triangle appears: the canvas no longer meets the goal, so the agent acts.
      { text: 'The new triangle is blue and sits at the top.\nDECISION: ACT' },
      {
        text: 'Collecting it. ',
        toolCalls: [
          { toolName: 'update_shape', input: { id: blueTriangle.id, x: 20, y: 660 } },
          // It notes what the canvas does not show, for the next time it looks.
          { toolName: 'remember', input: { notes: 'I have hoarded one blue triangle so far.' } },
        ],
      },
      { text: 'It is in the corner now.' },
      // A red square appears: the goal does not cover it, and is still met.
      { text: 'The only blue triangle is in the corner. The new shape is a red rectangle.\nDECISION: IGNORE' },
    ]);
    const setup = await canvasWithAgent(model, 'Whenever you find a blue triangle, hoard it in the bottom left corner.');
    try {
      await setup.turnsDone(1);

      await setup.personAdds(blueTriangle);
      await setup.turnsDone(2);
      const afterTriangle = (await setup.childState())!;
      const reaction = afterTriangle.conversation.turns[1];
      expect(reaction).toMatchObject({ trigger: 'change', status: 'completed', user: { name: 'Canvas' } });
      expect(reaction.prompt).toContain('Noticed a change:');
      expect(reaction.prompt).toContain('#3b82f6 triangle');
      expect(reaction.replies).toEqual(['Collecting it.', 'It is in the corner now.']);
      // Saving notes is not an action on the canvas: only the move shows in the chat.
      expect(reaction.actions.map((action) => action.tool)).toEqual(['update_shape']);
      expect(afterTriangle.notes).toBe('I have hoarded one blue triangle so far.');
      expect(parseAgents(await setup.object.get())[0].notes).toBe('I have hoarded one blue triangle so far.');
      expect(parseCanvas(await setup.object.get()).shapes[0]).toMatchObject({ id: blueTriangle.id, x: 20, y: 660 });

      // The goal was worked out from the job.
      expect(JSON.stringify(calls()[2].prompt)).toContain('Whenever you find a blue triangle');
      // The decision was made from the goal and from exactly what changed.
      const decision = JSON.stringify(calls()[3].prompt);
      expect(decision).toContain('Your standing goal: Every blue triangle on the canvas is in the bottom left corner.');
      expect(decision).toContain('was added at x=500, y=100');
      // The turn itself was told the goal is no longer met, and that it is not answering a person.
      const turn = JSON.stringify(calls()[4].prompt);
      expect(turn).toContain('This is not a message from a person');
      // What it found when it checked the canvas goes with it into the turn.
      expect(turn).toContain('The new triangle is blue and sits at the top.');
      expect(turn).toContain('Your standing goal: Every blue triangle');

      await setup.personAdds(redSquare);
      await expect.poll(() => calls().length, { timeout: 60_000, interval: 250 }).toBe(7);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      // It asked itself, decided not to act, and its chat shows nothing for it.
      expect((await setup.childState())!.completedTurns).toBe(2);
      expect(setup.chat.turns.filter((turn) => turn.status === 'started')).toHaveLength(2);
      // What it did itself, moving the triangle, was not news to it: only the square was.
      const second = JSON.stringify(calls()[6].prompt);
      expect(second).toContain(`${RED} rectangle`);
      expect(second).not.toContain('moved from');
      // Its notes went with it into the check.
      expect(second).toContain('I have hoarded one blue triangle so far.');
      expect(parseCanvas(await setup.object.get()).shapes).toHaveLength(2);
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(liveModel)('lets two agents keep answering each other for as long as the game lasts', async () => {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const template = process.env.CHANNEL_NAMESPACE;
    const canvasChannelName = channelNameFor(template, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(canvasChannelName).object;
    const user = { clientId: 'user-test0001', name: 'Tess' };
    const ROUNDS = 4;

    // Each player has one piece, and a turn is moving it one step along.
    const piece = (id: string, y: number): Shape => ({ ...seedShape, id, kind: 'text', x: 0, y, width: 40, height: 40, text: id[0].toUpperCase() });
    const pieces = { x: piece('xpiece01', 100), o: piece('opiece01', 300) };
    for (const shape of Object.values(pieces)) {
      await object.publish({ path: shapeKey(shape.id), mapCreate: { semantics: 'lww', entries: shapeEntries(shape) } });
    }

    const move = (shape: Shape, round: number): ScriptedStep[] => [
      { text: 'My turn. ', toolCalls: [{ toolName: 'update_shape', input: { id: shape.id, x: round * 100 } }] },
      { text: 'Moved.' },
    ];
    const answer = (shape: Shape, round: number): ScriptedStep[] => [{ text: 'The other player has moved.\nDECISION: ACT' }, ...move(shape, round)];
    const rest: ScriptedStep[] = Array.from({ length: 6 }, () => ({ text: 'Nothing for me to do.\nDECISION: IGNORE' }));
    const goal: ScriptedStep = { text: '{"watch": true, "goal": "After every move by the other player, my piece has moved one step."}' };
    // O is added first and waits. X is added second and opens. Then they answer each other.
    const players = {
      o: scriptedModel([
        { text: 'There are two pieces. Mine is O.' },
        { text: 'I will wait for X to move.' },
        goal,
        ...Array.from({ length: ROUNDS }, (_, round) => answer(pieces.o, round + 1)).flat(),
        ...rest,
      ]),
      x: scriptedModel([
        { text: 'There are two pieces. Mine is X.' },
        ...move(pieces.x, 1),
        goal,
        ...Array.from({ length: ROUNDS - 1 }, (_, round) => answer(pieces.x, round + 2)).flat(),
        ...rest,
      ]),
    };
    const models = { 'anthropic/claude-haiku-5.5': players.o.model, 'anthropic/claude-opus-5.5': players.x.model };

    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      // Each player has its own model, so each gets its own script.
      model: (modelId) => models[modelId as keyof typeof models],
      taskQueue,
    });
    const running = run();
    const addAgent = async (id: string, name: string, model: string, y: number) => {
      const agent = { id, name, x: 600, y, color: '#8b5cf6', model };
      await object.publish({
        path: agentKey(id),
        mapCreate: { semantics: 'lww', entries: { name: { data: { string: name } }, x: { data: { number: 600 } }, y: { data: { number: y } } } },
      });
      const job: PromptInput = { id: randomUUID(), text: `Play the game with the ${name} piece.`, target: { type: 'point', x: 600, y }, user };
      await env.client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
        workflowId,
        taskQueue,
        args: [{ canvasId, channelName: canvasChannelName, channelTemplate: template }],
        signal: 'addAgent',
        signalArgs: [{ agent, job }],
      });
      return env.client.workflow.getHandle(agentWorkflowId(canvasId, id));
    };
    const turns = async (handle: Awaited<ReturnType<typeof addAgent>>) =>
      handle.query<AgentWorkflowState>('state').then((state) => state.completedTurns, () => 0);

    try {
      const playerO = await addAgent('playero001', 'O', 'anthropic/claude-haiku-5.5', 500);
      await expect.poll(() => turns(playerO), { timeout: 60_000, interval: 250 }).toBe(1);
      await expect.poll(async () => (await playerO.query<AgentWorkflowState>('state')).goal?.watch, { timeout: 30_000 }).toBe(true);
      const playerX = await addAgent('playerx001', 'X', 'anthropic/claude-opus-5.5', 650);

      // X opens, then each answers the other: four moves each, eight in a row with no person
      // involved. Nothing tells either of them about the other's move but its own watch.
      await expect.poll(() => turns(playerO), { timeout: 120_000, interval: 500 }).toBe(1 + ROUNDS);
      await expect.poll(() => turns(playerX), { timeout: 60_000, interval: 500 }).toBe(ROUNDS);
      const after = parseCanvas(await object.get()).shapes;
      expect(after.find((shape) => shape.id === pieces.x.id)?.x).toBe(ROUNDS * 100);
      expect(after.find((shape) => shape.id === pieces.o.id)?.x).toBe(ROUNDS * 100);

      // Each turn after the first was started by the other player's move, and nobody else's.
      const state = await playerX.query<AgentWorkflowState>('state');
      expect(state.conversation.turns.slice(1).map((turn) => turn.trigger)).toEqual(Array(ROUNDS - 1).fill('change'));
      expect(state.conversation.turns[1].prompt).toContain('text "O" was moved from x=0, y=300 to x=100, y=300');

      await env.client.workflow.getHandle(workflowId).terminate('test finished');
      await playerO.terminate('test finished');
      await playerX.terminate('test finished');
    } finally {
      worker.shutdown();
      await running;
    }
  });

  it.skipIf(liveModel)('does not watch the canvas for a job that is done once and for all', async () => {
    const { model, calls } = scriptedModel([
      { text: 'The canvas is empty, so there is no house yet.' },
      { text: 'Here is your house.' },
      { text: '{"watch": false, "goal": "There is a house on the canvas."}' },
    ]);
    const setup = await canvasWithAgent(model, 'Draw a house.');
    try {
      await setup.turnsDone(1);
      await expect.poll(async () => (await setup.childState())?.goal?.watch, { timeout: 30_000, interval: 250 }).toBe(false);

      // The canvas changes, and the agent does not even ask the model about it.
      await setup.personAdds(redSquare);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      expect(calls()).toHaveLength(3);
      expect((await setup.childState())!.completedTurns).toBe(1);
      // Nothing on its sprite says it is keeping watch.
      expect(parseAgents(await setup.object.get())[0].goal).toBe('');
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(!liveModel)('acts on changes its job covers and leaves the rest, with the real model', async () => {
    const model = gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL);
    const setup = await canvasWithAgent(
      model,
      'Whenever you find a blue triangle, collect it and hoard them in the bottom left corner of the canvas.',
    );
    const shapeNow = async (id: string) => parseCanvas(await setup.object.get()).shapes.find((shape) => shape.id === id);
    try {
      await setup.turnsDone(1);

      // Not a blue triangle: the agent leaves it where it is, and says nothing.
      await setup.personAdds(redSquare);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      expect((await setup.childState())!.completedTurns).toBe(1);
      expect(await shapeNow(redSquare.id)).toMatchObject({ x: redSquare.x, y: redSquare.y });

      // A blue triangle: the agent collects it without being asked.
      await setup.personAdds(blueTriangle);
      await setup.turnsDone(2);
      const collected = (await shapeNow(blueTriangle.id))!;
      expect(collected.x).toBeLessThan(300);
      expect(collected.y).toBeGreaterThan(500);
      expect((await setup.childState())!.conversation.turns[1]).toMatchObject({ trigger: 'change', status: 'completed' });
      expect(await shapeNow(redSquare.id)).toMatchObject({ x: redSquare.x, y: redSquare.y });
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(!liveModel)('keeps a job phrased as a one-off true as shapes are added, with the real model', async () => {
    const model = gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL);
    const setup = await canvasWithAgent(model, 'Order all shapes along the bottom of the canvas from smallest to largest.');
    const shapes = async () => parseCanvas(await setup.object.get()).shapes;
    const area = (shape: Shape) => shape.width * shape.height;
    /** Every shape sits in the bottom half, and the shapes grow from left to right. */
    const ordered = (all: Shape[]) => {
      const row = [...all].sort((a, b) => a.x - b.x);
      return all.every((shape) => shape.y + shape.height > 520) && row.every((shape, index) => index === 0 || area(row[index - 1]) <= area(shape));
    };
    try {
      await setup.turnsDone(1);

      // Two shapes appear, far from the bottom: the agent puts them in order without being asked.
      await setup.personAdds({ ...seedShape, id: 'big00001', x: 700, y: 60, width: 240, height: 180 });
      await setup.personAdds({ ...seedShape, id: 'sml00001', kind: 'ellipse', x: 300, y: 80, width: 80, height: 80, color: RED });
      await expect.poll(async () => ordered(await shapes()), { timeout: 120_000, interval: 1000 }).toBe(true);

      // A third appears, of a size between the two: it belongs in the middle of the row.
      await setup.personAdds({ ...seedShape, id: 'mid00001', kind: 'triangle', x: 500, y: 200, width: 150, height: 120, color: '#22c55e' });
      await expect.poll(async () => (await shapes()).length === 3 && ordered(await shapes()), { timeout: 120_000, interval: 1000 }).toBe(true);
      const row = (await shapes()).sort((a, b) => a.x - b.x).map((shape) => shape.id);
      expect(row).toEqual(['sml00001', 'mid00001', 'big00001']);
    } finally {
      await setup.stop();
    }
  });

  /** A tic-tac-toe board as a person draws it: two vertical and two horizontal lines. */
  const line = (id: string, from: [number, number], to: [number, number]): Shape => ({
    id,
    kind: 'line',
    ...lineFromEndpoints({ x: from[0], y: from[1] }, { x: to[0], y: to[1] }),
    color: '#0f172a',
    text: '',
    z: 1,
  });
  const ticTacToeBoard: Shape[] = [
    line('grid0001', [500, 200], [500, 650]),
    line('grid0002', [650, 200], [650, 650]),
    line('grid0003', [350, 350], [800, 350]),
    line('grid0004', [350, 500], [800, 500]),
  ];

  it.skipIf(!liveModel)('uses what is already on the canvas when it is first given its job, with the real model', async () => {
    const model = gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL);
    // The agent is added in an empty corner, as a person would, well away from the board.
    const setup = await canvasWithAgent(
      model,
      'Play tic-tac-toe with me. I am X and you are O. I will go first.',
      ticTacToeBoard,
      { x: 120, y: 120 },
    );
    try {
      await setup.turnsDone(1);
      const state = (await setup.childState())!;
      const shapes = parseCanvas(await setup.object.get()).shapes;
      // The board was there: the agent does not draw another, or anything else before my first move.
      expect(shapes.filter((shape) => shape.kind === 'line')).toHaveLength(4);
      expect(shapes.length).toBeLessThanOrEqual(5);
      expect(state.conversation.turns[0].actions.filter((action) => action.tool === 'create_line')).toEqual([]);
      // And it says it has seen the board.
      expect(state.conversation.turns[0].replies.join(' ')).toMatch(/board|grid/i);
    } finally {
      await setup.stop();
    }
  });

  it.skipIf(!liveModel)('plays noughts and crosses between two agents past the first few moves, with the real model', async () => {
    const canvasId = `test-${randomUUID().slice(0, 8)}`;
    const workflowId = workflowIdForCanvas(canvasId);
    const template = process.env.CHANNEL_NAMESPACE;
    const canvasChannelName = channelNameFor(template, workflowId);
    const taskQueue = `test-${canvasId}`;
    const object = http.channels.get(canvasChannelName).object;
    const user = { clientId: 'user-test0001', name: 'Tess' };

    // The board, five X pieces down the left and four O pieces down the right, as a person sets it up.
    const piece = (id: string, text: string, color: string, x: number, y: number): Shape => ({
      ...seedShape,
      id,
      kind: 'text',
      x,
      y,
      width: 60,
      height: 80,
      color,
      text,
    });
    const setUp: Shape[] = [
      ...ticTacToeBoard,
      ...[0, 1, 2, 3, 4].map((index) => piece(`xpiece0${index}`, 'X', '#ef4444', 180, 150 + index * 110)),
      ...[0, 1, 2, 3].map((index) => piece(`opiece0${index}`, 'O', '#3b82f6', 980, 150 + index * 110)),
    ];
    for (const shape of setUp) {
      await object.publish({ path: shapeKey(shape.id), mapCreate: { semantics: 'lww', entries: shapeEntries(shape) } });
    }

    const { worker, run } = await createCanvasWorker({
      connection: env.nativeConnection,
      namespace: env.namespace ?? 'default',
      ablyApiKey,
      model: gateway(process.env.AGENT_MODEL ?? DEFAULT_MODEL),
      taskQueue,
    });
    const running = run();
    const addAgent = async (id: string, name: string, jobText: string, y: number) => {
      const agent = { id, name, x: 100, y, color: '#8b5cf6' };
      await object.publish({
        path: agentKey(id),
        mapCreate: { semantics: 'lww', entries: { name: { data: { string: name } }, x: { data: { number: 100 } }, y: { data: { number: y } } } },
      });
      const job: PromptInput = { id: randomUUID(), text: jobText, target: { type: 'point', x: 100, y }, user };
      await env.client.workflow.signalWithStart(CANVAS_WORKFLOW_TYPE, {
        workflowId,
        taskQueue,
        args: [{ canvasId, channelName: canvasChannelName, channelTemplate: template }],
        signal: 'addAgent',
        signalArgs: [{ agent, job }],
      });
      return env.client.workflow.getHandle(agentWorkflowId(canvasId, id));
    };
    /** The pieces that have been played: the ones that are on the board. */
    const played = async () =>
      parseCanvas(await object.get()).shapes.filter(
        (shape) => shape.kind === 'text' && shape.x > 330 && shape.x < 800 && shape.y > 180 && shape.y < 650,
      );

    try {
      const playerX = await addAgent('playerx001', 'Player X', 'Play the game of noughts and crosses with the X pieces.', 700);
      const playerO = await addAgent('playero001', 'Player O', 'Play the game of noughts and crosses with the O pieces.', 760);

      // The game used to stop after four moves. Six moves means each player has answered the other
      // at least twice more, with nobody telling them it was their turn.
      await expect.poll(async () => (await played()).length, { timeout: 280_000, interval: 2000 }).toBeGreaterThanOrEqual(6);
      const onBoard = await played();
      const count = (text: string) => onBoard.filter((shape) => shape.text === text).length;
      // They took turns: neither is more than one move ahead.
      expect(Math.abs(count('X') - count('O'))).toBeLessThanOrEqual(1);
      // And each kept notes about its own state.
      expect((await playerX.query<AgentWorkflowState>('state')).notes.length).toBeGreaterThan(0);
      expect((await playerO.query<AgentWorkflowState>('state')).notes.length).toBeGreaterThan(0);

      await env.client.workflow.getHandle(workflowId).terminate('test finished');
      await playerO.terminate('test finished');
      await playerX.terminate('test finished');
    } finally {
      worker.shutdown();
      await running;
    }
  }, 320_000);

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
