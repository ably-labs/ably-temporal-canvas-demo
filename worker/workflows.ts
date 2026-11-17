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
import { type ActionPlan, applyPlan, type PlannedOp, planToolCall, shapeEntries } from '../shared/agent-actions.js';
import { buildSystemPrompt, buildUserPrompt } from '../shared/agent-prompt.js';
import { type CanvasSnapshot, parseCanvas } from '../shared/canvas.js';
import { ACTION_MESSAGE_NAME, AGENT_CLIENT_ID, spaceChannelNameFor, TURN_MESSAGE_NAME } from '../shared/config.js';
import type { ActionEvent, PromptInput, TurnEvent } from '../shared/protocol.js';
import type { CanvasActivities, StepToolCall } from './activities.js';

export interface TurnSummary {
  user: string;
  prompt: string;
  reply: string;
  actions: string[];
}

export interface CanvasWorkflowInput {
  canvasId: string;
  channelName: string;
  /** How long the workflow waits for another prompt before it completes. */
  idleTimeoutMs?: number;
  /** Carried across continue-as-new. */
  history?: TurnSummary[];
  pending?: PromptInput[];
}

export interface CanvasWorkflowState {
  canvasId: string;
  channelName: string;
  activeTurnId: string | null;
  queued: number;
  completedTurns: number;
  history: TurnSummary[];
}

export const promptSignal = defineSignal<[PromptInput]>('prompt');
export const stateQuery = defineQuery<CanvasWorkflowState>('state');

const MAX_STEPS = 6;
const HISTORY_TURNS = 6;
const TURNS_BEFORE_CONTINUE_AS_NEW = 40;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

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
  const history: TurnSummary[] = [...(input.history ?? [])];
  const idleTimeoutMs = input.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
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
    history,
  }));

  for (;;) {
    if (queue.length === 0) {
      const received = await condition(() => queue.length > 0, idleTimeoutMs);
      if (!received) return { completedTurns };
    }
    const prompt = queue.shift()!;
    activeTurnId = prompt.id;
    const summary = await runTurn(input.channelName, prompt, history);
    activeTurnId = null;
    completedTurns += 1;
    history.push(summary);
    while (history.length > HISTORY_TURNS) history.shift();

    if (workflowInfo().continueAsNewSuggested || completedTurns >= TURNS_BEFORE_CONTINUE_AS_NEW) {
      await continueAsNew<typeof canvasWorkflow>({ ...input, history, pending: queue });
    }
  }
}

/** Runs one prompt to completion. A failed turn is reported to the canvas and does not fail the workflow. */
async function runTurn(channelName: string, prompt: PromptInput, history: TurnSummary[]): Promise<TurnSummary> {
  const turnId = prompt.id;
  const channel = ably.channels.get(channelName);
  const summary: TurnSummary = { user: prompt.user.name, prompt: prompt.text, reply: '', actions: [] };
  let step = 0;

  try {
    await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, { turnId, status: 'started' });
    await beginTurn({ channelName, prompt });

    let canvas = parseCanvas(await channel.object.get());
    const collaborators = await listCollaborators(channelName);
    const messages: ModelMessage[] = [
      ...historyMessages(history),
      { role: 'user', content: buildUserPrompt(prompt, canvas) },
    ];
    const replies: string[] = [];

    for (; step < MAX_STEPS; step++) {
      const result = await streamStep({
        channelName,
        turnId,
        step,
        system: buildSystemPrompt(canvas, collaborators),
        messages,
        allowTools: step < MAX_STEPS - 1,
      });
      messages.push(...result.responseMessages);
      if (result.text.trim()) replies.push(result.text.trim());

      const pending = unansweredToolCalls(result.toolCalls, result.responseMessages);
      if (pending.length === 0) break;

      const toolResults: Extract<ModelMessage, { role: 'tool' }>['content'] = [];
      for (const call of pending) {
        const plan = planToolCall(call, canvas, { newShapeId });
        const outcome = await executePlan(channelName, plan);
        if (outcome.ok) {
          canvas = applyPlan(canvas, plan);
          summary.actions.push(outcome.summary);
        }
        await publishStatus<ActionEvent>(channelName, ACTION_MESSAGE_NAME, {
          turnId,
          toolCallId: call.toolCallId,
          tool: call.toolName,
          ok: outcome.ok,
          summary: outcome.summary,
        });
        toolResults.push({
          type: 'tool-result',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          // The model needs a new shape's id to change it later. People reading the feed do not.
          output: outcome.ok
            ? { type: 'text', value: plan.type === 'create' ? `${outcome.summary}. Its id is "${plan.shape.id}".` : outcome.summary }
            : { type: 'error-text', value: outcome.summary },
        });
      }
      messages.push({ role: 'tool', content: toolResults });

      // Read the canvas again, so the next step sees what people changed in the meantime.
      canvas = parseCanvas(await channel.object.get());
    }

    summary.reply = replies.join(' ');
    await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, { turnId, status: 'completed' });
  } catch (error) {
    const message = describeError(error);
    summary.reply = `(failed: ${message})`;
    await CancellationScope.nonCancellable(async () => {
      await abortStep({ channelName, turnId, step }).catch((abortError) =>
        log.warn('abortStep failed', { error: describeError(abortError) }),
      );
      await publishStatus<TurnEvent>(channelName, TURN_MESSAGE_NAME, { turnId, status: 'failed', error: message });
      await endTurn({ channelName });
    });
    if (isCancellation(error)) throw error;
    log.error('Turn failed', { turnId, error: message });
    return summary;
  }

  await endTurn({ channelName });
  return summary;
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

function toObjectOperation(op: PlannedOp): HttpObjectOperation {
  if ('mapRemove' in op) return { objectId: 'root', mapRemove: op.mapRemove };
  return op.path === undefined ? { objectId: 'root', mapSet: op.mapSet } : { path: op.path, mapSet: op.mapSet };
}

/** Status messages are best-effort: a failed one is logged and does not fail the turn. */
async function publishStatus<T>(channelName: string, name: string, data: T): Promise<void> {
  try {
    await statusAbly.channels.get(channelName).publish(name, data);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Status publish failed', { name, error: describeError(error) });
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

function historyMessages(history: TurnSummary[]): ModelMessage[] {
  return history.flatMap((turn): ModelMessage[] => [
    { role: 'user', content: `${turn.user} asked: ${turn.prompt}` },
    {
      role: 'assistant',
      content: [turn.reply, turn.actions.length > 0 ? `(Actions taken: ${turn.actions.join('; ')})` : '']
        .filter(Boolean)
        .join(' ') || '(no reply)',
    },
  ]);
}

const newShapeId = (): string => uuid4().replace(/-/g, '').slice(0, 8);

function describeError(error: unknown): string {
  const details = getAblyErrorDetails(error);
  if (details) return `Ably error ${details.code}: ${details.message}`;
  if (error instanceof ActivityFailure && error.cause) return error.cause.message;
  if (error instanceof ApplicationFailure) return error.message ?? 'Application failure';
  return error instanceof Error ? error.message : String(error);
}
