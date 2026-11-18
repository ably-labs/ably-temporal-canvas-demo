/**
 * Workflow code. Temporal replays it, so it does no I/O of its own.
 *
 * There is one long-lived workflow per canvas. Prompts arrive as signals and run one at a time,
 * so two people asking the agent for something at once cannot interleave their edits.
 *
 * For each prompt the workflow drives the agent loop itself:
 *   1. An activity runs one model step and streams it to the canvas channel over the realtime
 *      channel pool, through the AI Transport adaptor.
 *   2. The workflow applies each tool call the step returned to LiveObjects, with
 *      `channel.object.publish()` from the Ably Temporal plugin. Each one is its own activity with
 *      deterministic operation ids, so a retry is not applied twice.
 *   3. The tool results go back to the model for the next step, until it answers with text.
 *
 * The workflow is also the conversation's store. It keeps each turn's prompt, reply and actions,
 * with the channel serial of the last message they account for. A client reads them with the
 * `conversation` query, then rewinds the channel to that serial for everything newer.
 */
import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  isCancellation,
  log,
  proxyActivities,
  proxyLocalActivities,
  setHandler,
  uuid4,
  workflowInfo,
} from '@temporalio/workflow';
import { getAblyErrorDetails, TemporalAblyHttpClient } from '@ably/pubsub-server/temporal/workflow';
import type { HttpObjectOperation } from '@ably/pubsub-server/liveobjects';
import type { ModelMessage } from 'ai';
import {
  type ActionPlan,
  affectedShape,
  applyPlan,
  type PlannedOp,
  planToolCall,
  shapeEntries,
} from '../shared/agent-actions.js';
import { buildCanvasUpdate, buildSystemPrompt, buildUserPrompt, describeShapeForModel } from '../shared/agent-prompt.js';
import { type CanvasSnapshot, parseCanvas } from '../shared/canvas.js';
import { ACTION_MESSAGE_NAME, AGENT_CLIENT_ID, spaceChannelNameFor, TURN_MESSAGE_NAME } from '../shared/config.js';
import { newerSerial, replyText, snapshotConversation, trimTurns } from '../shared/conversation.js';
import type { ActionEvent, PromptInput, StoredConversation, StoredTurn, TurnEvent } from '../shared/protocol.js';
import type { CanvasActivities, StepToolCall } from './activities.js';

export interface CanvasWorkflowInput {
  canvasId: string;
  channelName: string;
  /**
   * How long the workflow waits for another prompt before it completes. Unset, it waits for good:
   * the workflow holds the conversation, and an idle workflow costs nothing to keep.
   */
  idleTimeoutMs?: number;
  /** Carried across continue-as-new. */
  conversation?: StoredConversation;
  pending?: PromptInput[];
}

export interface CanvasWorkflowState {
  canvasId: string;
  channelName: string;
  activeTurnId: string | null;
  queued: number;
  completedTurns: number;
  conversation: StoredConversation;
}

export const promptSignal = defineSignal<[PromptInput]>('prompt');
export const stateQuery = defineQuery<CanvasWorkflowState>('state');
/** The stored turns and the serial to rewind the channel to. The API serves it to browsers. */
export const conversationQuery = defineQuery<StoredConversation>('conversation');

const MAX_STEPS = 6;
/** How many earlier turns the model is shown. */
const MODEL_HISTORY_TURNS = 6;
const TURNS_BEFORE_CONTINUE_AS_NEW = 40;

const { beginTurn, prepareShapeCreate, endTurn, abortStep } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 3 },
});

const { streamStep } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: '3 minutes',
  heartbeatTimeout: '15 seconds',
  retry: { maximumAttempts: 3 },
  // Wait for a cancelled step to stop piping, so its last messages land before the abort.
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});

const { pointAt } = proxyLocalActivities<CanvasActivities>({
  startToCloseTimeout: '5 seconds',
  retry: { maximumAttempts: 1 },
});

// Canvas reads and writes. Every attempt stays inside Ably's two-minute deduplication window.
const ably = new TemporalAblyHttpClient({
  activityOptions: { startToCloseTimeout: '30 seconds', scheduleToCloseTimeout: '90 seconds' },
});

// Best-effort status messages and presence checks: local activities, a few quick attempts.
const statusAbly = new TemporalAblyHttpClient({
  localActivityOptions: { startToCloseTimeout: '10 seconds', retry: { maximumAttempts: 3 } },
});

export async function canvasWorkflow(input: CanvasWorkflowInput): Promise<{ completedTurns: number }> {
  const queue: PromptInput[] = [...(input.pending ?? [])];
  const conversation: StoredConversation = snapshotConversation(input.conversation ?? { turns: [] });
  let activeTurnId: string | null = null;
  let completedTurns = 0;

  setHandler(promptSignal, (prompt) => {
    queue.push(prompt);
  });
  setHandler(stateQuery, () => ({
    canvasId: input.canvasId,
    channelName: input.channelName,
    activeTurnId,
    queued: queue.length,
    completedTurns,
    conversation: snapshotConversation(conversation),
  }));
  setHandler(conversationQuery, () => snapshotConversation(conversation));

  for (;;) {
    if (queue.length === 0) {
      if (input.idleTimeoutMs === undefined) await condition(() => queue.length > 0);
      else if (!(await condition(() => queue.length > 0, input.idleTimeoutMs))) return { completedTurns };
    }
    const prompt = queue.shift()!;
    activeTurnId = prompt.id;
    await runTurn(input.channelName, prompt, conversation);
    activeTurnId = null;
    completedTurns += 1;
    conversation.turns = trimTurns(conversation.turns);

    if (workflowInfo().continueAsNewSuggested || completedTurns >= TURNS_BEFORE_CONTINUE_AS_NEW) {
      await continueAsNew<typeof canvasWorkflow>({ ...input, conversation, pending: queue });
    }
  }
}

/**
 * Runs one prompt to completion, and stores the turn as it goes. A failed turn is reported to the
 * canvas and does not fail the workflow.
 *
 * Each time something lands on the channel, the turn and the stored serial are updated in the same
 * workflow task, so a query never sees a serial that is ahead of the turns. A turn can be ahead of
 * the serial for a moment, and a rewind can deliver the message at the serial itself again. Either
 * way a client receives a message it already has, and ignores it.
 */
async function runTurn(channelName: string, prompt: PromptInput, conversation: StoredConversation): Promise<void> {
  const turnId = prompt.id;
  const channel = ably.channels.get(channelName);
  const earlier = conversation.turns.filter((turn) => turn.status !== 'running').slice(-MODEL_HISTORY_TURNS);
  const turn: StoredTurn = {
    id: turnId,
    user: prompt.user,
    target: prompt.target,
    prompt: prompt.text,
    replies: [],
    actions: [],
    status: 'running',
  };
  conversation.turns.push(turn);
  const persistedUpTo = (serial: string | null | undefined) => {
    conversation.serial = newerSerial(conversation.serial, serial);
  };
  let step = 0;

  try {
    persistedUpTo(await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, { turnId, status: 'started' }));
    // From here a client that loads rewinds to just after the prompt, and gets the whole reply.
    persistedUpTo((await beginTurn({ channelName, prompt })).serial);

    let canvas = parseCanvas(await channel.object.get());
    const collaborators = await listCollaborators(channelName);
    // The system prompt holds instructions only. The canvas goes into the conversation, where each
    // snapshot has a place in time: before the agent's changes here, and after them further down.
    const system = buildSystemPrompt(collaborators);
    const messages: ModelMessage[] = [
      ...historyMessages(earlier),
      { role: 'user', content: buildUserPrompt(prompt, canvas) },
    ];

    for (; step < MAX_STEPS; step++) {
      const result = await streamStep({
        channelName,
        turnId,
        step,
        system,
        messages,
        allowTools: step < MAX_STEPS - 1,
      });
      messages.push(...result.responseMessages);
      turn.replies[step] = result.text.trim();
      persistedUpTo(result.serial);

      const pending = unansweredToolCalls(result.toolCalls, result.responseMessages);
      if (pending.length === 0) break;

      const toolResults: Extract<ModelMessage, { role: 'tool' }>['content'] = [];
      let applied = 0;
      for (const call of pending) {
        const plan = planToolCall(call, canvas, { newShapeId });
        const outcome = await executePlan(channelName, plan);
        if (outcome.ok) {
          canvas = applyPlan(canvas, plan);
          applied += 1;
        }
        const action: ActionEvent = {
          turnId,
          toolCallId: call.toolCallId,
          tool: call.toolName,
          ok: outcome.ok,
          summary: outcome.summary,
        };
        const actionSerial = await publishStatus<ActionEvent>(channelName, ACTION_MESSAGE_NAME, action);
        turn.actions.push(action);
        persistedUpTo(actionSerial);
        toolResults.push({
          type: 'tool-result',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          output: outcome.ok
            ? { type: 'text', value: toolResultText(outcome.summary, plan, canvas) }
            : { type: 'error-text', value: outcome.summary },
        });
      }
      messages.push({ role: 'tool', content: toolResults });

      // Read the canvas again, so the next step also sees what people changed in the meantime. It
      // follows the tool results, labelled as the state after the agent's own changes, so the model
      // does not take those changes for the starting point and make them again.
      canvas = parseCanvas(await channel.object.get());
      messages.push({ role: 'user', content: buildCanvasUpdate(canvas, applied) });
    }

    const completedSerial = await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, { turnId, status: 'completed' });
    turn.status = 'completed';
    persistedUpTo(completedSerial);
  } catch (error) {
    const message = describeError(error);
    await CancellationScope.nonCancellable(async () => {
      await abortStep({ channelName, turnId, step }).catch((abortError) =>
        log.warn('abortStep failed', { error: describeError(abortError) }),
      );
      const failedSerial = await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, {
        turnId,
        status: 'failed',
        error: message,
      });
      turn.status = 'failed';
      turn.error = message;
      persistedUpTo(failedSerial);
      await endTurn({ channelName });
    });
    if (isCancellation(error)) throw error;
    log.error('Turn failed', { turnId, error: message });
    return;
  }

  await endTurn({ channelName });
}

type Outcome = { ok: boolean; summary: string };

/** Publishes a plan's operations to LiveObjects through the Ably Temporal plugin. */
async function executePlan(channelName: string, plan: ActionPlan): Promise<Outcome> {
  if (plan.type === 'error') return { ok: false, summary: plan.message };
  const object = ably.channels.get(channelName).object;

  try {
    if (plan.point) await pointAt({ channelName, ...plan.point }).catch(() => undefined);

    if (plan.type === 'create') {
      // A plain `mapCreate` cannot be deduplicated, so a retry could create the shape twice. The
      // id is computed in an activity first, and the create carries it, so a retry is a no-op.
      const { objectId, nonce, initialValue } = await prepareShapeCreate({
        channelName,
        entries: shapeEntries(plan.shape),
      });
      await object.publish([
        { objectId, mapCreateWithObjectId: { initialValue, nonce } },
        { objectId: 'root', mapSet: { key: plan.key, value: { objectId } } },
      ]);
    } else {
      await object.publish(plan.ops.map(toObjectOperation));
    }
    return { ok: true, summary: plan.summary };
  } catch (error) {
    // Ably rejected the operation, for example because someone deleted the shape a moment ago.
    // The model gets the reason as the tool result, and can react to it.
    const details = error instanceof ActivityFailure ? getAblyErrorDetails(error) : undefined;
    if (!details) throw error;
    return { ok: false, summary: `Ably rejected the change (${details.code}): ${details.message}` };
  }
}

/**
 * What the model is told about a change that worked: the summary people see, and the shape as it
 * is after the change, with its id, so the model can see the result and refer to the shape later.
 */
function toolResultText(summary: string, plan: ActionPlan, after: CanvasSnapshot): string {
  const shape = affectedShape(plan, after);
  return shape ? `Done. ${summary}. The shape is now: ${JSON.stringify(describeShapeForModel(shape))}` : `Done. ${summary}.`;
}

function toObjectOperation(op: PlannedOp): HttpObjectOperation {
  if ('mapRemove' in op) return { objectId: 'root', mapRemove: op.mapRemove };
  return op.path === undefined ? { objectId: 'root', mapSet: op.mapSet } : { path: op.path, mapSet: op.mapSet };
}

/**
 * Publishes a status message and returns its channel serial. Status messages are best-effort: a
 * failed one is logged, returns no serial and does not fail the turn.
 */
async function publishStatus<T>(channelName: string, name: string, data: T): Promise<string | undefined> {
  try {
    const { serials } = await statusAbly.channels.get(channelName).publish(name, data);
    return serials.at(-1) ?? undefined;
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Status publish failed', { name, error: describeError(error) });
    return undefined;
  }
}

/** The names of the people in the canvas's space, read from presence over REST. */
async function listCollaborators(channelName: string): Promise<string[]> {
  try {
    const page = await statusAbly.channels.get(spaceChannelNameFor(channelName)).presence.get({ limit: 50 });
    const names = new Set<string>();
    for (const member of page.items) {
      if (member.clientId === AGENT_CLIENT_ID) continue;
      const name = (member.data as { profileUpdate?: { current?: { name?: unknown } } } | undefined)?.profileUpdate
        ?.current?.name;
      names.add(typeof name === 'string' && name ? name : member.clientId);
    }
    return [...names].sort();
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Presence check failed', { error: describeError(error) });
    return [];
  }
}

/** Tool calls the SDK has not already answered itself (it answers a call it could not parse). */
function unansweredToolCalls(toolCalls: StepToolCall[], responseMessages: ModelMessage[]): StepToolCall[] {
  const answered = new Set<string>();
  for (const message of responseMessages) {
    if (message.role !== 'tool') continue;
    for (const part of message.content) {
      if (part.type === 'tool-result') answered.add(part.toolCallId);
    }
  }
  return toolCalls.filter((call) => !answered.has(call.toolCallId));
}

/** Earlier turns, as the model sees them. */
function historyMessages(turns: StoredTurn[]): ModelMessage[] {
  return turns.flatMap((turn): ModelMessage[] => {
    const done = turn.actions.filter((action) => action.ok).map((action) => action.summary);
    const reply = turn.status === 'failed' ? `(failed: ${turn.error ?? 'unknown error'})` : replyText(turn);
    return [
      { role: 'user', content: `${turn.user.name} asked: ${turn.prompt}` },
      {
        role: 'assistant',
        content: [reply, done.length > 0 ? `(Actions taken: ${done.join('; ')})` : ''].filter(Boolean).join(' ') || '(no reply)',
      },
    ];
  });
}

const newShapeId = (): string => uuid4().replace(/-/g, '').slice(0, 8);

function describeError(error: unknown): string {
  const details = getAblyErrorDetails(error);
  if (details) return `Ably error ${details.code}: ${details.message}`;
  if (error instanceof ActivityFailure && error.cause) return error.cause.message;
  if (error instanceof ApplicationFailure) return error.message ?? 'Application failure';
  return error instanceof Error ? error.message : String(error);
}
