/**
 * Workflow code. Temporal replays it, so it does no I/O of its own.
 *
 * There are two workflows:
 *
 *   - `canvasWorkflow`, one per canvas. It is the canvas's own agent, which has no sprite, and it
 *     is the parent of every agent people put on the canvas.
 *   - `agentWorkflow`, one per agent on the canvas, started as a child of the canvas's workflow.
 *     Each has its own channel for its chat, and a sprite on the canvas that it moves as it works.
 *
 * Both are long-lived and take prompts as signals, one at a time. For each prompt they run the
 * same agent loop:
 *   1. An activity runs one model step and streams it to the agent's chat channel over the
 *      realtime channel pool, through the AI Transport adaptor.
 *   2. The workflow applies each tool call the step returned to LiveObjects on the canvas channel,
 *      with `channel.object.publish()` from the Ably Temporal plugin. Each one is its own activity
 *      with deterministic operation ids, so a retry is not applied twice.
 *   3. The tool results go back to the model for the next step, until it answers with text.
 *
 * An agent on the canvas also acts without being asked. It restates its job as a standing goal:
 * the state of the canvas the job is there to bring about. While a canvas has agents on it, the
 * canvas's workflow runs one activity that subscribes to the canvas's LiveObjects state and
 * signals that workflow when the shapes change, whoever changed them. The canvas's workflow passes
 * the signal on to each agent. The agent then reads the canvas, works out what changed since it
 * last looked, and asks the model whether the canvas still meets its goal. Only if it does not
 * does the agent take a turn. It keeps notes about its own state between turns.
 *
 * Each workflow is also its conversation's store. It keeps each turn's prompt, reply and actions,
 * with the channel serial of the last message they account for. A client reads them with the
 * `conversation` query, then rewinds the chat channel to that serial for everything newer.
 */
import {
  ActivityCancellationType,
  ActivityFailure,
  allHandlersFinished,
  ApplicationFailure,
  CancellationScope,
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  ParentClosePolicy,
  proxyActivities,
  setHandler,
  sleep,
  startChild,
  uuid4,
  workflowInfo,
} from '@temporalio/workflow';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { getAblyErrorDetails, TemporalAblyHttpClient } from '@ably/pubsub-server/temporal/workflow';
import type { HttpObjectOperation } from '@ably/pubsub-server/liveobjects';
import type { ModelMessage } from 'ai';
import {
  type ActionPlan,
  affectedShape,
  applyPlan,
  describeActivity,
  type PlannedOp,
  planToolCall,
  shapeEntries,
  targetShape,
} from '../shared/agent-actions.js';
import {
  type AgentIdentity,
  buildCanvasUpdate,
  buildGoalPrompt,
  buildReactionDecisionPrompt,
  buildSurveyPrompt,
  buildSystemPrompt,
  buildUserPrompt,
  describeShapeForModel,
  parseGoal,
  parseReactionDecision,
  type StandingGoal,
} from '../shared/agent-prompt.js';
import { describeChanges, summariseChanges } from '../shared/canvas-diff.js';
import { agentKey, type AgentStatus, type CanvasSnapshot, parseCanvas, type Shape, standBeside } from '../shared/canvas.js';
import {
  ACTION_MESSAGE_NAME,
  agentWorkflowId,
  CANVAS_AGENT_NAME,
  channelNameFor,
  spaceChannelNameFor,
  TURN_MESSAGE_NAME,
} from '../shared/config.js';
import { newerSerial, replyText, snapshotConversation, trimTurns } from '../shared/conversation.js';
import {
  buildNotification,
  DEVICE_ID,
  deviceToNotify,
  findPerson,
  MAX_NOTIFICATION_LENGTH,
  parseDevices,
  peopleAway,
  peopleToNotify,
  type Person,
  type PresentPerson,
  rememberPerson,
} from '../shared/people.js';
import {
  type ActionEvent,
  CANVAS_OBSERVER,
  type NewAgent,
  type PromptInput,
  type PromptUser,
  type StoredConversation,
  type StoredTurn,
  type TurnEvent,
} from '../shared/protocol.js';
import { type AgentSuggestion, buildSuggestionPrompt, parseSuggestions, SUGGESTION_MODEL } from '../shared/suggestions.js';
import type { CanvasActivities, StepToolCall, StreamStepResult } from './activities.js';

/** The tool an agent keeps its notes with. It matches `REMEMBER_TOOL` in `tools.ts`, which a workflow cannot import. */
const REMEMBER_TOOL = 'remember';
/** The tool an agent sends a push notification with. It matches `NOTIFY_TOOL` in `tools.ts`. */
const NOTIFY_TOOL = 'notify_person';
const MAX_NOTES_LENGTH = 800;
/** Said to an agent before its last step for a request, which has no tools. */
const LAST_STEP_NOTE =
  'You have used all the steps you have for this request, so you cannot call tools again. Say in one or two sentences what you did, and what is left to do, if anything.';

/** An agent on the canvas, as the canvas's workflow remembers it. */
export interface AgentRecord {
  id: string;
  name: string;
  workflowId: string;
  channelName: string;
}

export interface CanvasWorkflowInput {
  canvasId: string;
  channelName: string;
  /** The CHANNEL_NAMESPACE template, for naming the channels of the agents this workflow starts. */
  channelTemplate?: string;
  /**
   * How long the workflow waits for another prompt before it completes. Unset, it waits for good:
   * the workflow holds the conversation, and an idle workflow costs nothing to keep. A workflow
   * with agents on its canvas does not complete: it is their watch on the canvas.
   */
  idleTimeoutMs?: number;
  /** Carried across continue-as-new. */
  conversation?: StoredConversation;
  pending?: PromptInput[];
  agents?: AgentRecord[];
  /** The model chosen for the canvas's own agent. Unset, the worker's default is used. */
  model?: string;
  /** The people who have asked the canvas's own agent for something, and how to reach them off the canvas. */
  people?: Person[];
}

export interface CanvasWorkflowState {
  canvasId: string;
  channelName: string;
  activeTurnId: string | null;
  queued: number;
  completedTurns: number;
  conversation: StoredConversation;
  agents: AgentRecord[];
  model?: string;
}

export interface AgentWorkflowInput {
  canvasId: string;
  agentId: string;
  name: string;
  /** The agent's own channel, which carries its chat. */
  channelName: string;
  /** The canvas's channel, which holds the shapes and the agent's sprite in LiveObjects. */
  canvasChannelName: string;
  /** Carried across continue-as-new. The first run starts with the agent's job in `pending`. */
  conversation?: StoredConversation;
  pending?: PromptInput[];
  /** The canvas as the agent last accounted for it. Changes are worked out against it. */
  lastSeen?: CanvasSnapshot;
  /** The agent's job, restated as the state of the canvas it keeps. */
  goal?: StandingGoal;
  /** The model chosen for the agent. Unset, the worker's default is used. */
  model?: string;
  /** The agent's notes to itself about its own state. */
  notes?: string;
  /** The people who have asked the agent for something, and how to reach them off the canvas. */
  people?: Person[];
}

export interface AgentWorkflowState {
  agentId: string;
  name: string;
  channelName: string;
  activeTurnId: string | null;
  queued: number;
  completedTurns: number;
  conversation: StoredConversation;
  /** The agent's standing goal, once it has worked one out from its job. */
  goal?: StandingGoal;
  model?: string;
  notes: string;
}

export interface AddAgentInput {
  agent: NewAgent;
  /** What the agent is for. It becomes the first message of the chat with the agent. */
  job: PromptInput;
}

export const promptSignal = defineSignal<[PromptInput]>('prompt');
export const addAgentSignal = defineSignal<[AddAgentInput]>('addAgent');
export const removeAgentSignal = defineSignal<[string]>('removeAgent');
/**
 * The shapes or the background of the canvas have changed. The `watchCanvas` activity sends it to
 * the canvas's workflow, which sends it on to the workflow of each agent on the canvas. It says
 * only that something changed: an agent reads the canvas to find out what.
 */
export const canvasChangedSignal = defineSignal('canvasChanged');
/** Sets the model the workflow's agent uses, from its next model call on. */
export const setModelSignal = defineSignal<[string]>('setModel');
/**
 * A tool call of the model step that is streaming. The step's activity sends it as soon as the
 * model has finished writing the call, so the workflow applies it while the rest still streams.
 */
export const toolCallSignal = defineSignal<[ToolCallEvent]>('toolCall');
export const stateQuery = defineQuery<CanvasWorkflowState | AgentWorkflowState>('state');
/** The stored turns and the serial to rewind the chat channel to. The API serves it to browsers. */
export const conversationQuery = defineQuery<StoredConversation>('conversation');

const MAX_STEPS = 6;
/**
 * An agent on the canvas may be given a job of many small moves, made one at a time for people to
 * follow, such as solving a puzzle. It gets more steps for a request than the canvas's own agent.
 */
const AGENT_MAX_STEPS = 40;
/** How many earlier turns the model is shown. */
const MODEL_HISTORY_TURNS = 6;
const TURNS_BEFORE_CONTINUE_AS_NEW = 40;
/** How long an agent waits after a change before it looks, so a burst of edits is one change to it. */
const SETTLE_MS = 1500;
/**
 * The watching activity has no end of its own: it runs until the workflow cancels it. Temporal
 * will not schedule an activity without a start-to-close or schedule-to-close timeout, so it is
 * given one that it never reaches. Its heartbeat is what shows that it is still running.
 */
const WATCH_NEVER_ENDS_MS = 10 * 365 * 24 * 60 * 60 * 1000;
/** How long the canvas's workflow waits before it starts a watch again that has failed for good. */
const WATCH_RESTART_MS = 30_000;
/** How long an agent takes to walk to what it is about to change, so people see it arrive first. */
const WALK_MS = 300;

const { beginTurn, prepareShapeCreate, abortStep } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 3 },
});

const { streamStep, askModel } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: '3 minutes',
  heartbeatTimeout: '15 seconds',
  retry: { maximumAttempts: 3 },
  // Wait for a cancelled step to stop piping, so its last messages land before the abort.
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});

// The watch on a canvas, for the agents on it. It runs for as long as there are any: if a worker
// stops heartbeating, Temporal starts the activity again on another, for as many times as it takes.
const { watchCanvas } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: WATCH_NEVER_ENDS_MS,
  heartbeatTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds' },
});

// Canvas reads and writes. Every attempt stays inside Ably's two-minute deduplication window.
const ably = new TemporalAblyHttpClient({
  activityOptions: { startToCloseTimeout: '30 seconds', scheduleToCloseTimeout: '90 seconds' },
});

// Best-effort status messages, sprite updates and presence checks: local activities, a few quick attempts.
const statusAbly = new TemporalAblyHttpClient({
  localActivityOptions: { startToCloseTimeout: '10 seconds', retry: { maximumAttempts: 3 } },
});

/**
 * The canvas's own agent, and the parent of the agents on the canvas.
 *
 * Adding an agent starts a child workflow for it. Children are abandoned, not terminated, when this
 * workflow continues as new, and this workflow reaches them by workflow id afterwards.
 *
 * It also holds the one watch on the canvas, and tells the agents when the canvas changes.
 */
export async function canvasWorkflow(input: CanvasWorkflowInput): Promise<{ completedTurns: number }> {
  const queue: PromptInput[] = [...(input.pending ?? [])];
  const conversation: StoredConversation = snapshotConversation(input.conversation ?? { turns: [] });
  const agents: AgentRecord[] = [...(input.agents ?? [])];
  let activeTurnId: string | null = null;
  let completedTurns = 0;
  let model = input.model;
  let people = [...(input.people ?? [])];
  /** Tool calls the step that is streaming has passed on, for the turn to apply. */
  const incoming: ToolCallEvent[] = [];
  /** The watch on the canvas, while there are agents on it. */
  let watching: CancellationScope | undefined;

  /**
   * Starts the watch when the first agent is put on the canvas, and ends it when the last one is
   * removed: with no agent to tell, a change to the canvas is nobody's business here. The
   * activity runs until it is cancelled. Each time it starts it reports a change, so that the
   * agents look at whatever happened while no watch was in place.
   */
  const keepWatch = () => {
    if (agents.length === 0) {
      watching?.cancel();
      watching = undefined;
      return;
    }
    if (watching) return;
    const scope = new CancellationScope();
    watching = scope;
    scope
      .run(async () => {
        for (;;) {
          try {
            await watchCanvas({ canvasChannelName: input.channelName });
          } catch (error) {
            if (isCancellation(error)) throw error;
            // Temporal retries the activity for as long as it takes, so this is a failure it does
            // not retry. The agents would never hear of a change again: start another watch.
            log.error('The watch on the canvas failed', { error: describeError(error) });
            await sleep(WATCH_RESTART_MS);
          }
        }
      })
      .catch((error) => {
        if (!isCancellation(error)) log.error('The watch on the canvas stopped', { error: describeError(error) });
      });
  };

  setHandler(promptSignal, (prompt) => {
    queue.push(prompt);
  });
  setHandler(setModelSignal, (modelId) => {
    model = modelId;
  });
  setHandler(toolCallSignal, (event) => {
    incoming.push(event);
  });
  // The canvas has changed: tell every agent on it. An agent that has just been removed, or has
  // ended by itself, cannot be told, and need not be.
  setHandler(canvasChangedSignal, async () => {
    await Promise.all(
      agents.map((agent) =>
        getExternalWorkflowHandle(agent.workflowId)
          .signal(canvasChangedSignal)
          .catch((error) => log.warn('Could not tell the agent about a change', { agentId: agent.id, error: describeError(error) })),
      ),
    );
  });

  setHandler(addAgentSignal, async ({ agent, job }) => {
    if (agents.some((existing) => existing.id === agent.id)) return;
    const workflowId = agentWorkflowId(input.canvasId, agent.id);
    const record: AgentRecord = {
      id: agent.id,
      name: agent.name,
      workflowId,
      channelName: channelNameFor(input.channelTemplate, workflowId),
    };
    agents.push(record);
    keepWatch();
    try {
      await startChild(agentWorkflow, {
        workflowId,
        args: [
          {
            canvasId: input.canvasId,
            agentId: agent.id,
            name: agent.name,
            channelName: record.channelName,
            canvasChannelName: input.channelName,
            pending: [job],
            model: agent.model,
          },
        ],
        // The agent outlives this run: it keeps going when this workflow continues as new.
        parentClosePolicy: ParentClosePolicy.ABANDON,
      });
    } catch (error) {
      // A repeated signal for an agent that is already running.
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  });

  setHandler(removeAgentSignal, async (agentId) => {
    const index = agents.findIndex((agent) => agent.id === agentId);
    const workflowId = index === -1 ? agentWorkflowId(input.canvasId, agentId) : agents[index].workflowId;
    if (index !== -1) agents.splice(index, 1);
    keepWatch();
    // Cancelling lets the agent end a turn it is in the middle of, and tell its chat.
    await getExternalWorkflowHandle(workflowId)
      .cancel()
      .catch((error) => log.warn('Could not cancel the agent', { agentId, error: describeError(error) }));
    // Take the sprite off the canvas, in case the browser that asked did not.
    await ably.channels
      .get(input.channelName)
      .object.publish({ objectId: 'root', mapRemove: { key: agentKey(agentId) } })
      .catch((error) => log.warn('Could not remove the agent from the canvas', { agentId, error: describeError(error) }));
  });

  setHandler(stateQuery, () => ({
    canvasId: input.canvasId,
    channelName: input.channelName,
    activeTurnId,
    queued: queue.length,
    completedTurns,
    conversation: snapshotConversation(conversation),
    agents: agents.map((agent) => ({ ...agent })),
    model,
  }));
  setHandler(conversationQuery, () => snapshotConversation(conversation));

  const context: TurnContext = {
    chatChannelName: input.channelName,
    canvasChannelName: input.channelName,
    identity: { name: CANVAS_AGENT_NAME, embodied: false },
    incoming,
    modelId: () => model,
    // The canvas's own agent has no tool to notify people with. But as with every agent, anyone
    // who leaves the canvas during one of its turns is told how the turn went.
    people: {
      canvasId: input.canvasId,
      agentId: '',
      list: () => people,
      remember: (user) => {
        people = rememberPerson(people, user);
      },
    },
  };

  // The agents carried over from the run before this one.
  keepWatch();

  for (;;) {
    // Every change to the canvas adds to this workflow's history, so with agents on the canvas the
    // history can fill up while nobody asks the canvas's own agent for anything.
    const somethingToDo = () => queue.length > 0 || workflowInfo().continueAsNewSuggested;
    if (!somethingToDo()) {
      if (input.idleTimeoutMs === undefined) await condition(somethingToDo);
      else if (!(await condition(somethingToDo, input.idleTimeoutMs)) && agents.length === 0) return { completedTurns };
    }
    const prompt = queue.shift();
    if (prompt) {
      activeTurnId = prompt.id;
      await runTurn(context, prompt, conversation);
      activeTurnId = null;
      completedTurns += 1;
      conversation.turns = trimTurns(conversation.turns);
    }

    if (workflowInfo().continueAsNewSuggested || completedTurns >= TURNS_BEFORE_CONTINUE_AS_NEW) {
      // An agent that is being added or removed, and a change that is being passed on, must be
      // settled before this run ends.
      await condition(allHandlersFinished);
      // The next run starts its own watch.
      watching?.cancel();
      await continueAsNew<typeof canvasWorkflow>({ ...input, conversation, pending: queue, agents, model, people });
    }
  }
}

// One quick question to the model, for the form that adds an agent. The form does not wait long.
const { askModel: askModelQuickly } = proxyActivities<CanvasActivities>({
  startToCloseTimeout: '20 seconds',
  heartbeatTimeout: '10 seconds',
  retry: { maximumAttempts: 2 },
});

export interface SuggestAgentsInput {
  canvasChannelName: string;
  /** Names of the agents already on the canvas. */
  takenNames: string[];
  /** Where the new agent will stand. */
  point?: { x: number; y: number };
}

/**
 * Suggests agents to add to a canvas: it reads the canvas through the Ably Temporal plugin, asks
 * the model what would be useful on it, and returns the names and jobs. The API runs it while the
 * form that adds an agent is open, and it keeps nothing.
 */
export async function suggestAgentsWorkflow(input: SuggestAgentsInput): Promise<AgentSuggestion[]> {
  const canvas = parseCanvas(await ably.channels.get(input.canvasChannelName).object.get());
  const { system, prompt } = buildSuggestionPrompt({ canvas, takenNames: input.takenNames, point: input.point });
  const answer = await askModelQuickly({ system, prompt, modelId: SUGGESTION_MODEL });
  return parseSuggestions(answer, input.takenNames);
}

/**
 * An agent on the canvas. It starts with its job as its first prompt, then waits for more.
 * Removing the agent cancels this workflow.
 */
export async function agentWorkflow(input: AgentWorkflowInput): Promise<void> {
  const queue: PromptInput[] = [...(input.pending ?? [])];
  const conversation: StoredConversation = snapshotConversation(input.conversation ?? { turns: [] });
  let activeTurnId: string | null = null;
  let completedTurns = 0;
  let lastSeen = input.lastSeen;
  let goal = input.goal;
  let model = input.model;
  let notes = input.notes ?? '';
  let people = [...(input.people ?? [])];
  /** Tool calls the step that is streaming has passed on, for the turn to apply. */
  const incoming: ToolCallEvent[] = [];
  /**
   * Whether the canvas may have changed since the agent last looked. The canvas's workflow says
   * when it has. Each run starts by looking, for what happened while one run handed over to the next.
   */
  const canvas = { changed: true };

  setHandler(promptSignal, (prompt) => {
    queue.push(prompt);
  });
  setHandler(setModelSignal, (modelId) => {
    model = modelId;
  });
  setHandler(toolCallSignal, (event) => {
    incoming.push(event);
  });
  setHandler(canvasChangedSignal, () => {
    canvas.changed = true;
  });
  setHandler(stateQuery, () => ({
    agentId: input.agentId,
    name: input.name,
    channelName: input.channelName,
    activeTurnId,
    queued: queue.length,
    completedTurns,
    conversation: snapshotConversation(conversation),
    goal,
    model,
    notes,
  }));
  setHandler(conversationQuery, () => snapshotConversation(conversation));

  const context: TurnContext = {
    chatChannelName: input.channelName,
    canvasChannelName: input.canvasChannelName,
    identity: { name: input.name, embodied: true },
    actorKey: agentKey(input.agentId),
    incoming,
    modelId: () => model,
    notes: {
      read: () => notes,
      write: (text) => {
        notes = text;
      },
    },
    people: {
      canvasId: input.canvasId,
      agentId: input.agentId,
      list: () => people,
      remember: (user) => {
        people = rememberPerson(people, user);
      },
    },
  };

  /** What people have asked the agent since its job, most recent last. */
  const laterRequests = () =>
    conversation.turns
      .slice(1)
      .filter((turn) => !turn.trigger)
      .map((turn) => turn.prompt)
      .slice(-4);

  /**
   * Restates the agent's job, and what it has been asked since, as a standing goal. The goal is
   * also written to the agent's sprite, so people can see what it is keeping true.
   */
  const workOutGoal = async () => {
    const job = conversation.turns[0]?.prompt;
    if (!job) return;
    try {
      const question = buildGoalPrompt({ name: input.name, job, laterRequests: laterRequests() });
      goal = parseGoal(await askModel({ ...question, modelId: model }), job);
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.warn('Could not work out a standing goal', { error: describeError(error) });
      // Watch with the job as the goal: better to look when it is not needed than to miss a change.
      goal = { watch: true, goal: job };
    }
    await updateActor(context, { goal: goal.watch ? goal.goal : '' });
  };

  /**
   * Runs a turn, then accounts for it: what this agent did itself is not news to it. Its own
   * changes go on top of the canvas as it last accounted for it, and not the canvas as it is now,
   * so an edit someone else made during the turn is still a change the agent has yet to look at.
   */
  const takeTurn = async (prompt: PromptInput, baseline: CanvasSnapshot | undefined) => {
    activeTurnId = prompt.id;
    // The first message is the agent's job. It studies the canvas before it starts on it.
    const isJob = conversation.turns.length === 0 && !prompt.trigger;
    const result = await runTurn(context, prompt, conversation, { studyCanvasFirst: isJob });
    activeTurnId = null;
    completedTurns += 1;
    conversation.turns = trimTurns(conversation.turns);
    const before = baseline ?? result.canvasAtStart;
    if (before) lastSeen = result.plans.reduce(applyPlan, before);
    // A message can set the agent's job or change it, so its goal is worked out again.
    if (!prompt.trigger) await workOutGoal();
  };

  /** Looks at what changed, asks the model whether the canvas still meets the agent's goal, and acts if it does not. */
  const lookAtCanvas = async () => {
    const now = parseCanvas(await ably.channels.get(input.canvasChannelName).object.get());
    const standing = goal;
    // The agent is not keeping watch: its job was done once and for all, or its first turn never
    // got as far as reading the canvas. It does not look at changes, and no model is asked.
    if (!lastSeen || !standing?.watch) {
      lastSeen = now;
      return;
    }
    // What changed since the agent last accounted for the canvas. Its own changes are already
    // accounted for, so the watch telling it about them comes to nothing here.
    const changes = describeChanges(lastSeen, now);
    if (changes.length === 0) {
      lastSeen = now;
      return;
    }

    await updateActor(context, { status: 'thinking', statusText: 'Looking at what changed' });
    // If the question cannot be asked, act: the turn itself can still find nothing to do.
    let act = true;
    // What the agent found when it checked the canvas goes with it into the turn.
    let reading: string | undefined;
    try {
      const question = buildReactionDecisionPrompt({ name: input.name, goal: standing.goal, notes, changes, canvas: now });
      const decision = parseReactionDecision(await askModel({ ...question, modelId: model }));
      act = decision.act;
      reading = decision.reason || undefined;
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.warn('Could not decide whether to react to a change', { error: describeError(error) });
    }
    if (!act) {
      // The canvas still meets the goal. Nothing goes in the agent's chat.
      await updateActor(context, { status: 'idle', statusText: '' });
      lastSeen = now;
      return;
    }

    const prompt: PromptInput = {
      id: uuid4(),
      text: summariseChanges(changes),
      target: { type: 'canvas' },
      user: CANVAS_OBSERVER,
      trigger: 'change',
      changes,
      goal: standing.goal,
      ...(reading ? { reading } : {}),
    };
    await takeTurn(prompt, now);
  };

  for (;;) {
    if (queue.length === 0 && !canvas.changed) await condition(() => queue.length > 0 || canvas.changed);

    if (queue.length > 0) {
      // A message from a person comes before a change the agent has noticed.
      await takeTurn(queue.shift()!, lastSeen);
    } else {
      // Let a burst of edits finish, so the agent looks once at where things ended up.
      await sleep(SETTLE_MS);
      if (queue.length > 0) continue;
      canvas.changed = false;
      await lookAtCanvas();
    }

    if (workflowInfo().continueAsNewSuggested || completedTurns >= TURNS_BEFORE_CONTINUE_AS_NEW) {
      await continueAsNew<typeof agentWorkflow>({ ...input, conversation, pending: queue, lastSeen, goal, model, notes, people });
    }
  }
}

/** What differs between the canvas's own agent and an agent on the canvas. */
interface TurnContext {
  /** Where the agent's replies and status messages go. */
  chatChannelName: string;
  /** Where the shapes are. */
  canvasChannelName: string;
  identity: AgentIdentity;
  /** The key of the agent's sprite on the canvas's channel object. The canvas's own agent has none. */
  actorKey?: string;
  /** The tool calls the running step's activity has passed on. The workflow's signal handler adds to it. */
  incoming: ToolCallEvent[];
  /** The model chosen for the agent, read at each model call, so a change takes effect mid-turn. */
  modelId(): string | undefined;
  /** The agent's notes to itself. Only agents on the canvas keep them. */
  notes?: { read(): string; write(text: string): void };
  /**
   * The people who have asked the agent for something, and how to reach them once they have left
   * the canvas. Its presence makes the workflow notify anyone who leaves the canvas during a turn.
   */
  people?: PeopleContext;
}

/** One tool call of a model step, passed on by the step's activity as soon as the model has finished writing it. */
export interface ToolCallEvent {
  turnId: string;
  step: number;
  call: StepToolCall;
}

/** What a tool call came to, as the model is told it. */
type ToolResult = Extract<ModelMessage, { role: 'tool' }>['content'][number];

interface PeopleContext {
  canvasId: string;
  /** The agent on the canvas whose chat a notification opens. Empty for the canvas's own agent. */
  agentId: string;
  list(): Person[];
  remember(user: PromptUser): void;
}

interface TurnResult {
  /** The changes the agent made to the canvas, in order. */
  plans: ActionPlan[];
  /** The canvas as the agent read it when the turn began, if the turn got that far. */
  canvasAtStart?: CanvasSnapshot;
}

/**
 * Runs one prompt to completion, and stores the turn as it goes. A failed turn is reported to the
 * chat and does not fail the workflow.
 *
 * Each time something lands on the chat channel, the turn and the stored serial are updated in the
 * same workflow task, so a query never sees a serial that is ahead of the turns. A turn can be
 * ahead of the serial for a moment, and a rewind can deliver the message at the serial itself
 * again. Either way a client receives a message it already has, and ignores it.
 */
async function runTurn(
  context: TurnContext,
  prompt: PromptInput,
  conversation: StoredConversation,
  options: { studyCanvasFirst?: boolean } = {},
): Promise<TurnResult> {
  const { chatChannelName, canvasChannelName } = context;
  const turnId = prompt.id;
  const canvasChannel = ably.channels.get(canvasChannelName);
  const earlier = modelHistory(conversation.turns);
  // A request from a person: the agent can reach them later, when they have left the canvas.
  if (!prompt.trigger) context.people?.remember(prompt.user);
  const turn: StoredTurn = {
    id: turnId,
    // How to reach the person's browser is the agent's to know, and not for the chat everyone reads.
    user: { clientId: prompt.user.clientId, name: prompt.user.name },
    target: prompt.target,
    prompt: prompt.text,
    replies: [],
    actions: [],
    status: 'running',
    ...(prompt.trigger ? { trigger: prompt.trigger } : {}),
  };
  conversation.turns.push(turn);
  const turnResult: TurnResult = { plans: [] };
  const persistedUpTo = (serial: string | null | undefined) => {
    conversation.serial = newerSerial(conversation.serial, serial);
  };
  let step = 0;
  // Who is on the canvas as the turn begins.
  const atStart: Person[] = [];
  // The devices notified during the turn, by the agent itself or at the end of it.
  const notifiedDevices = new Set<string>();

  /**
   * Tells everyone who cannot see how the turn went: the people the agent has worked for, and
   * anyone who was on the canvas when the turn began, who have the bell on and whose device has
   * nobody on the canvas now. This is done here, and not left to the model, so that it happens at
   * the end of every turn, whoever or whatever started it. A device is told once in a turn: one
   * the agent has notified already is not told again.
   */
  const tellThoseAway = async (message: string): Promise<void> => {
    if (!context.people) return;
    const nowPresent = await listPresent(canvasChannelName);
    // If presence cannot be read, nobody is notified: there is no telling who is away.
    if (!nowPresent) return;
    const devices = await readDevices(canvasChannelName);
    const away = peopleToNotify({
      known: context.people.list(),
      atStart,
      present: nowPresent,
      devices,
      ...(prompt.trigger ? {} : { askedBy: prompt.user.clientId }),
      alreadyNotified: notifiedDevices,
    });
    for (const member of away) {
      const toolCallId = `told-${turnId}-${member.clientId}`;
      const outcome = await sendNotification(context.people, context.identity.name, member, message.slice(0, MAX_NOTIFICATION_LENGTH), toolCallId, notifiedDevices);
      const action: ActionEvent = { turnId, toolCallId, tool: NOTIFY_TOOL, ...outcome };
      const actionSerial = await publishStatus<ActionEvent>(chatChannelName, ACTION_MESSAGE_NAME, action);
      turn.actions.push(action);
      persistedUpTo(actionSerial);
    }
  };

  try {
    persistedUpTo(await publishStatus<TurnEvent>(chatChannelName, TURN_MESSAGE_NAME, { turnId, status: 'started' }));
    // From here a client that loads rewinds to just after the prompt, and gets the whole reply.
    persistedUpTo((await beginTurn({ channelName: chatChannelName, prompt })).serial);
    await updateActor(context, { status: 'thinking', statusText: 'Reading the canvas' });

    let canvas = parseCanvas(await canvasChannel.object.get());
    turnResult.canvasAtStart = canvas;
    const present = (await listPresent(canvasChannelName)) ?? [];
    // The person who asked counts as on the canvas as the turn begins, even if they closed it the
    // moment they had asked.
    atStart.push(...present);
    if (!prompt.trigger && !atStart.some((member) => member.clientId === prompt.user.clientId)) atStart.push({ ...prompt.user });
    const collaborators = [...new Set(present.map((member) => member.name))].sort();
    const away = peopleAway(context.people?.list() ?? [], present.map((member) => member.clientId)).map((person) => person.name);
    // The system prompt holds instructions only. The canvas goes into the conversation, where each
    // snapshot has a place in time: before the agent's changes here, and after them further down.
    const system = buildSystemPrompt(collaborators, context.identity, [...new Set(away)]);

    // An agent that has just been given its job looks at the canvas before it acts: it is asked
    // what the shapes form and what the job needs that is already there, and its answer goes with
    // the job. Without this it starts from the job, and makes things the canvas already has.
    let reading = prompt.reading;
    if (options.studyCanvasFirst) {
      await updateActor(context, { status: 'thinking', statusText: 'Studying the canvas' });
      try {
        const question = buildSurveyPrompt({ name: context.identity.name, job: prompt.text, canvas });
        reading = await askModel({ ...question, modelId: context.modelId() });
      } catch (error) {
        if (isCancellation(error)) throw error;
        // The agent can still do its job from the list of shapes alone.
        log.warn('Could not study the canvas before starting', { error: describeError(error) });
      }
    }

    const messages: ModelMessage[] = [
      ...historyMessages(earlier),
      { role: 'user', content: buildUserPrompt({ ...prompt, reading, notes: context.notes?.read() }, canvas) },
    ];

    const maxSteps = context.actorKey ? AGENT_MAX_STEPS : MAX_STEPS;
    for (; step < maxSteps; step++) {
      // The last step has no tools. The agent is told, so that it says where it got to and does
      // not end the request without a word.
      if (step === maxSteps - 1 && step > 0) messages.push({ role: 'user', content: LAST_STEP_NOTE });
      await updateActor(context, { status: 'thinking', statusText: step === 0 ? 'Thinking' : 'Checking the result' });
      // The calls of this step are applied as they arrive, not when the step ends: the model goes
      // on streaming the rest while the first shapes are already on the canvas.
      let applied = 0;
      const results = new Map<string, { call: StepToolCall; result: ToolResult }>();
      // An action that lands while the step is streaming is stored with the turn at once, but the
      // serial a new client rewinds to is not moved past it yet. The step's text so far was sent
      // before the action and is only stored when the step ends, so a client that rewound to the
      // action would never get it. Rewinding to before the step gives it the whole step again,
      // and it ignores the actions it already has.
      const heldSerials: (string | undefined)[] = [];
      let stepHasEnded = false;
      const accountFor = (serial: string | undefined) => {
        if (stepHasEnded) persistedUpTo(serial);
        else heldSerials.push(serial);
      };
      const applyCall = async (call: StepToolCall): Promise<ToolResult> => {
        if (call.toolName === REMEMBER_TOOL && context.notes) {
          // The agent's notes to itself. They change nothing on the canvas, and are not an action in
          // its chat: they are kept here, and shown on its sprite for people to read.
          const text = String((call.input as { notes?: unknown } | null)?.notes ?? '').slice(0, MAX_NOTES_LENGTH);
          context.notes.write(text);
          await updateActor(context, { notes: text });
          return {
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: { type: 'text', value: 'Saved. You will be given these notes the next time you look at the canvas.' },
          };
        }
        if (call.toolName === NOTIFY_TOOL && context.people) {
          // A push notification to someone who has left the canvas. It changes no shape, but it is
          // an action in the agent's chat, so everyone can see who was told what.
          await updateActor(context, { status: 'working', statusText: 'Sending a notification' });
          const outcome = await notifyPerson(context.people, context.identity.name, canvasChannelName, call, notifiedDevices);
          const action: ActionEvent = { turnId, toolCallId: call.toolCallId, tool: call.toolName, ...outcome };
          const actionSerial = await publishStatus<ActionEvent>(chatChannelName, ACTION_MESSAGE_NAME, action);
          turn.actions.push(action);
          accountFor(actionSerial);
          return {
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: { type: outcome.ok ? 'text' : 'error-text', value: outcome.summary },
          };
        }
        const plan = planToolCall(call, canvas, { newShapeId });
        await walkTo(context, targetShape(plan, canvas), describeActivity(call, plan, canvas));
        const outcome = await executePlan(canvasChannelName, plan);
        if (outcome.ok) {
          canvas = applyPlan(canvas, plan);
          applied += 1;
          turnResult.plans.push(plan);
        }
        const action: ActionEvent = {
          turnId,
          toolCallId: call.toolCallId,
          tool: call.toolName,
          ok: outcome.ok,
          summary: outcome.summary,
        };
        const actionSerial = await publishStatus<ActionEvent>(chatChannelName, ACTION_MESSAGE_NAME, action);
        turn.actions.push(action);
        accountFor(actionSerial);
        return {
          type: 'tool-result',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          output: outcome.ok
            ? { type: 'text', value: toolResultText(outcome.summary, plan, canvas) }
            : { type: 'error-text', value: outcome.summary },
        };
      };
      /** The calls the activity has passed on for this step that have not been applied yet. */
      const arrived = () => context.incoming.filter((event) => event.turnId === turnId && event.step === step && !results.has(event.call.toolCallId));
      const applyArrived = async () => {
        for (let next = arrived()[0]; next; next = arrived()[0]) results.set(next.call.toolCallId, { call: next.call, result: await applyCall(next.call) });
      };

      let result: StreamStepResult | undefined;
      let failure: unknown;
      let ended = false;
      const stepIsStreaming = streamStep({
        channelName: chatChannelName,
        turnId,
        step,
        system,
        messages,
        allowTools: step < maxSteps - 1,
        modelId: context.modelId(),
        keepsNotes: context.notes !== undefined,
      }).then(
        (value) => {
          result = value;
        },
        (error) => {
          failure = error;
        },
      ).finally(() => {
        ended = true;
      });
      while (!ended) {
        await condition(() => ended || arrived().length > 0);
        await applyArrived();
      }
      await stepIsStreaming;
      await applyArrived();
      context.incoming.length = 0;

      stepHasEnded = true;
      if (!result) {
        // The step failed. With nothing applied, the turn fails, as it always did. With some calls
        // applied, the changes are on the canvas and cannot be made again, so the step ends here
        // with what it did: the model is shown those calls and their results, and goes on.
        if (results.size === 0) throw failure;
        log.warn('A step failed part of the way through. Going on with what it had done', { turnId, step, error: describeError(failure) });
        persistedUpTo((await abortStep({ channelName: chatChannelName, turnId, step })).serial);
        turn.replies[step] = '';
        heldSerials.forEach(persistedUpTo);
        messages.push({
          role: 'assistant',
          content: [...results.values()].map(({ call }) => ({ type: 'tool-call' as const, toolCallId: call.toolCallId, toolName: call.toolName, input: call.input })),
        });
        messages.push({ role: 'tool', content: [...results.values()].map((done) => done.result) });
      } else {
        const finished: StreamStepResult = result;
        messages.push(...finished.responseMessages);
        turn.replies[step] = finished.text.trim();
        persistedUpTo(finished.serial);
        heldSerials.forEach(persistedUpTo);

        const pending = unansweredToolCalls(finished.toolCalls, finished.responseMessages);
        if (pending.length === 0) {
          if (finished.toolCalls.length === 0) break;
          // Every call was refused before it got here, because its input did not fit the tool. The
          // refusals are in the conversation already, so the model can put its calls right.
          continue;
        }
        // Any call that was not passed on while the step streamed is applied now.
        for (const call of pending) if (!results.has(call.toolCallId)) results.set(call.toolCallId, { call, result: await applyCall(call) });
        messages.push({ role: 'tool', content: pending.map((call) => results.get(call.toolCallId)!.result) });
      }

      // Read the canvas again, so the next step also sees what people changed in the meantime. It
      // follows the tool results, labelled as the state after the agent's own changes, so the model
      // does not take those changes for the starting point and make them again.
      canvas = parseCanvas(await canvasChannel.object.get());
      // Who is on the canvas is read again too. A person who asked for something may have left
      // since the turn began, and the agent then has to tell them what it did some other way.
      const whoIsHere = context.people ? await describePresence(context.people, canvasChannelName) : '';
      messages.push({ role: 'user', content: [buildCanvasUpdate(canvas, applied), whoIsHere].filter(Boolean).join('\n') });
    }

    // The agent's own closing words are what those who are away are told.
    await tellThoseAway(turn.replies.filter(Boolean).at(-1) ?? `${context.identity.name} has finished a turn on the canvas.`);

    const completedSerial = await publishStatus<TurnEvent>(chatChannelName, TURN_MESSAGE_NAME, { turnId, status: 'completed' });
    turn.status = 'completed';
    persistedUpTo(completedSerial);
    await updateActor(context, { status: 'idle', statusText: '' });
  } catch (error) {
    const message = describeError(error);
    await CancellationScope.nonCancellable(async () => {
      await abortStep({ channelName: chatChannelName, turnId, step }).catch((abortError) =>
        log.warn('abortStep failed', { error: describeError(abortError) }),
      );
      const failedSerial = await publishStatus<TurnEvent>(chatChannelName, TURN_MESSAGE_NAME, {
        turnId,
        status: 'failed',
        error: message,
      });
      turn.status = 'failed';
      turn.error = message;
      persistedUpTo(failedSerial);
      await updateActor(context, { status: 'idle', statusText: isCancellation(error) ? '' : 'Something went wrong' });
      // Those who are away are told of a turn that failed too. A turn that was stopped is not news.
      if (!isCancellation(error)) {
        await tellThoseAway(`${context.identity.name} could not finish: ${message}`).catch((notifyError) =>
          log.warn('Could not tell those away that the turn failed', { error: describeError(notifyError) }),
        );
      }
    });
    if (isCancellation(error)) throw error;
    log.error('Turn failed', { turnId, error: message });
  }
  return turnResult;
}

/**
 * The earlier turns the model is shown: the most recent ones, and always the first. For an agent
 * on the canvas the first turn is its job, which has to stay in view however long the chat gets.
 */
function modelHistory(turns: StoredTurn[]): StoredTurn[] {
  const finished = turns.filter((turn) => turn.status !== 'running');
  if (finished.length <= MODEL_HISTORY_TURNS) return finished;
  return [finished[0], ...finished.slice(-(MODEL_HISTORY_TURNS - 1))];
}

interface ActorUpdate {
  x?: number;
  y?: number;
  status?: AgentStatus;
  statusText?: string;
  goal?: string;
  notes?: string;
}

/**
 * Updates the agent's sprite in LiveObjects on the canvas channel. Best-effort: the sprite shows
 * what the agent is doing, and a failed update must not fail the work itself. It also fails once
 * the agent has been removed from the canvas, which is expected.
 */
async function updateActor(context: TurnContext, update: ActorUpdate): Promise<void> {
  const { actorKey } = context;
  if (!actorKey) return;
  const ops: HttpObjectOperation[] = Object.entries(update).map(([key, value]) => ({
    path: actorKey,
    mapSet: { key, value: typeof value === 'number' ? { number: value } : { string: value } },
  }));
  try {
    await statusAbly.channels.get(context.canvasChannelName).object.publish(ops);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Agent sprite update failed', { error: describeError(error) });
  }
}

/** Moves the agent's sprite beside the shape it is about to change, and says what it is doing there. */
async function walkTo(context: TurnContext, shape: Shape | undefined, activity: string): Promise<void> {
  if (!context.actorKey) return;
  await updateActor(context, { ...(shape ? standBeside(shape) : {}), status: 'working', statusText: activity });
  if (shape) await sleep(WALK_MS);
}

type Outcome = { ok: boolean; summary: string };

/** Publishes a plan's operations to LiveObjects through the Ably Temporal plugin. */
async function executePlan(canvasChannelName: string, plan: ActionPlan): Promise<Outcome> {
  if (plan.type === 'error') return { ok: false, summary: plan.message };
  const object = ably.channels.get(canvasChannelName).object;

  try {
    if (plan.type === 'create') {
      // A plain `mapCreate` cannot be deduplicated, so a retry could create the shape twice. The
      // id is computed in an activity first, and the create carries it, so a retry is a no-op.
      const { objectId, nonce, initialValue } = await prepareShapeCreate({
        channelName: canvasChannelName,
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

/**
 * The people in the canvas's space, read from presence over REST. Someone who closes the canvas
 * leaves presence. Undefined when presence could not be read, which is not the same as nobody.
 */
async function listPresent(canvasChannelName: string): Promise<PresentPerson[] | undefined> {
  try {
    const page = await statusAbly.channels.get(spaceChannelNameFor(canvasChannelName)).presence.get({ limit: 100 });
    return page.items.map((member) => {
      const profile = (member.data as { profileUpdate?: { current?: { name?: unknown; deviceId?: unknown } } } | undefined)?.profileUpdate?.current;
      const name = profile?.name;
      // A browser that is registered for notifications says in presence which device it is. This
      // is where it is, and not a wish to be notified: that is the person's bell, on the canvas.
      const deviceId = typeof profile?.deviceId === 'string' && DEVICE_ID.test(profile.deviceId) ? profile.deviceId : undefined;
      return { clientId: member.clientId, name: typeof name === 'string' && name ? name : member.clientId, ...(deviceId ? { deviceId } : {}) };
    });
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Presence check failed', { error: describeError(error) });
    return undefined;
  }
}

/**
 * Sends a push notification to one of the people the agent has worked for, if they are no longer
 * in the canvas's presence set. Someone who is still there can see the agent's work, so is not
 * notified. The result is what the agent is told, and what its chat shows.
 */
async function notifyPerson(
  people: PeopleContext,
  agentName: string,
  canvasChannelName: string,
  call: StepToolCall,
  notifiedDevices: Set<string>,
): Promise<{ ok: boolean; summary: string }> {
  const input = (call.input ?? {}) as { name?: unknown; message?: unknown };
  const name = String(input.name ?? '').trim();
  const message = String(input.message ?? '').trim();
  if (!message) return { ok: false, summary: 'A notification needs a message.' };
  const person = findPerson(people.list(), name);
  if (!person) {
    const known = [...new Set(people.list().map((other) => other.name))];
    return {
      ok: false,
      summary: `Nobody called "${name}" has asked you for anything, so they cannot be notified.${known.length > 0 ? ` You can notify: ${known.join(', ')}.` : ''}`,
    };
  }
  // Read presence now, and not from the start of the turn: the person may have come or gone since.
  // If presence cannot be read, send it: a notification too many is better than one that is missed.
  const present = (await listPresent(canvasChannelName)) ?? [];
  const outcome = deviceToNotify(person, present, await readDevices(canvasChannelName));
  if ('deviceId' in outcome) return sendNotification(people, agentName, { ...person, deviceId: outcome.deviceId }, message, call.toolCallId, notifiedDevices);
  if (outcome.reason === 'on-canvas') return { ok: true, summary: `${person.name} is on the canvas, so no notification was sent` };
  if (outcome.reason === 'device-on-canvas') {
    return { ok: true, summary: `Someone is on the canvas on ${person.name}'s device, so no notification was sent` };
  }
  return { ok: false, summary: `${person.name} has left the canvas and has not turned on notifications, so they could not be told.` };
}

/**
 * The device of each person with notifications on, as their browsers keep them on the canvas.
 * Empty when the canvas could not be read: an agent then goes by what it already knows.
 */
async function readDevices(canvasChannelName: string): Promise<Record<string, string>> {
  try {
    return parseDevices(await ably.channels.get(canvasChannelName).object.get());
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('Could not read the devices on the canvas', { error: describeError(error) });
    return {};
  }
}

/** Publishes a push notification to a person's browser through the Ably Temporal plugin. */
async function sendNotification(
  people: PeopleContext,
  agentName: string,
  person: Person & { deviceId: string },
  message: string,
  tag: string,
  notifiedDevices: Set<string>,
): Promise<{ ok: boolean; summary: string }> {
  try {
    // A retried publish sends the notification again. The tag makes the second replace the first.
    await ably.push.admin.publish(
      { deviceId: person.deviceId },
      buildNotification({ agentName, canvasId: people.canvasId, agentId: people.agentId, clientId: person.clientId, message, tag }),
    );
    notifiedDevices.add(person.deviceId);
    return { ok: true, summary: `Notified ${person.name}: ${message}` };
  } catch (error) {
    if (isCancellation(error)) throw error;
    return { ok: false, summary: `The notification to ${person.name} could not be sent: ${describeError(error)}` };
  }
}

/** Who is on the canvas now, and which of the people the agent has worked for are not, for the model. */
async function describePresence(people: PeopleContext, canvasChannelName: string): Promise<string> {
  const present = await listPresent(canvasChannelName);
  // Presence could not be read. The agent goes by what it was told when the turn began.
  if (!present) return '';
  const here = [...new Set(present.map((member) => member.name))].sort();
  const away = [...new Set(peopleAway(people.list(), present.map((member) => member.clientId)).map((person) => person.name))];
  return [
    here.length > 0 ? `People on the canvas now: ${here.join(', ')}.` : 'Nobody is on the canvas now.',
    away.length > 0 ? `People you have worked for who are not on the canvas now, and so see nothing you do or say: ${away.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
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
