/**
 * Activity code. It runs on the worker, which holds the Ably API key and the model credentials.
 *
 * The activities are a factory over their dependencies, which is Temporal's pattern for sharing
 * clients between activities. A test passes a fake pool or a mock model.
 */
import { ApplicationFailure, Context, getClient } from '@temporalio/activity';
import { type LanguageModel, type ModelMessage, streamText, toUIMessageStream, type UIMessage } from 'ai';
import { vercelAdaptor } from '@ably/ai-transport/vercel';
import type { RealtimeChannelPool } from '@ably/pubsub-server';
import type { ObjectValue } from '../shared/agent-actions.js';
import type { PromptInput, StreamHeaders } from '../shared/protocol.js';
import type { CanvasWatcher } from './canvas-watcher.js';
import { agentTools, canvasTools } from './tools.js';

export interface ObjectIdGenerator {
  /** Computes the id of a map that a `mapCreateWithObjectId` operation will create. */
  generateMapId(
    channelName: string,
    entries: Record<string, { data: ObjectValue }>,
  ): Promise<{ objectId: string; nonce: string; initialValue: string }>;
}

export interface ActivityDeps {
  /** Shared realtime connections. Every activity publishes its stream through a handle. */
  pool: RealtimeChannelPool;
  objectIds: ObjectIdGenerator;
  /**
   * The model to call for an agent. It is given the model chosen for the agent, if any, and falls
   * back to the worker's default. A test returns a mock whatever is asked for.
   */
  resolveModel(modelId?: string): LanguageModel;
  /** Subscribes to a canvas's LiveObjects state, for the canvas's workflow. */
  watcher: CanvasWatcher;
  /**
   * Signals a workflow. Defaults to the worker's own Temporal client, which an activity can reach.
   * A test can pass its own.
   */
  signalWorkflow?(workflowId: string, signal: string, ...args: unknown[]): Promise<void>;
}

/** How long a burst of edits has to pause before the canvas's workflow is told the canvas has changed. */
const WATCH_DEBOUNCE_MS = 400;

export interface StreamStepInput {
  channelName: string;
  turnId: string;
  step: number;
  system: string;
  messages: ModelMessage[];
  /** False on the last allowed step, so the model has to finish with text. */
  allowTools: boolean;
  /** The model chosen for this agent. Unset, the worker's default is used. */
  modelId?: string;
  /** Whether the agent is on the canvas, and so has the tools to keep notes and to notify people. */
  keepsNotes?: boolean;
}

export interface StepToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface StreamStepResult {
  text: string;
  toolCalls: StepToolCall[];
  /** The assistant (and any tool) messages of this step, to append to the conversation. */
  responseMessages: ModelMessage[];
  finishReason: string;
  /** The channel serial of the last message the step published. */
  serial?: string;
}

/** The id of the UI message that one model step streams into. Stable across activity retries. */
export function stepMessageId(turnId: string, step: number): string {
  return `${turnId}-step-${step}`;
}

export type CanvasActivities = ReturnType<typeof createActivities>;

export function createActivities({ pool, objectIds, resolveModel, watcher, signalWorkflow }: ActivityDeps) {

  return {
    /** Starts a turn: the user's prompt goes on the agent's chat channel, so everyone sees who asked for what. */
    async beginTurn({ channelName, prompt }: { channelName: string; prompt: PromptInput }): Promise<{ serial?: string }> {
      const channel = pool.get(channelName);
      try {
        const message: UIMessage = {
          id: prompt.id,
          role: 'user',
          metadata: { user: prompt.user, target: prompt.target, ...(prompt.trigger ? { trigger: prompt.trigger } : {}) },
          parts: [{ type: 'text', text: prompt.text }],
        };
        // The workflow stores the serial, so a client that loads now rewinds to just after the prompt.
        const { serial } = await vercelAdaptor(channel).send(
          { type: 'user-message', message },
          { headers: { requestId: prompt.id } },
        );
        return { serial };
      } finally {
        channel.release();
      }
    },

    /**
     * Runs one model step and streams it to the channel as it is generated. The step ends when the
     * model stops, either with text or with tool calls for the workflow to apply.
     */
    async streamStep(input: StreamStepInput): Promise<StreamStepResult> {
      const { channelName, turnId, step } = input;
      const context = Context.current();
      const { activityId, attempt, workflowExecution } = context.info;
      const headers: StreamHeaders = {
        requestId: turnId,
        step,
        activityId: `${workflowExecution?.workflowId ?? "standalone"}/${activityId}`,
        attempt,
      };
      const signal = context.cancellationSignal;
      const channel = pool.get(channelName);
      const adaptor = vercelAdaptor(channel);
      const heartbeat = setInterval(() => context.heartbeat(), 1000);

      // Each tool call is passed to the workflow the moment the model has finished writing it, so
      // the workflow applies it while the rest of the step still streams. The calls go one after
      // another, in the model's order. The worker's Temporal client is only within reach while the
      // activity's own code runs, so it is taken now.
      const workflowId = workflowExecution?.workflowId;
      const temporal = signalWorkflow || !workflowId ? undefined : getClient();
      const tellWorkflow =
        signalWorkflow ?? (async (id: string, name: string, ...args: unknown[]) => void (await temporal!.workflow.getHandle(id).signal(name, ...args)));
      let passedOn = 0;
      let passing: Promise<void> = Promise.resolve();
      const passOn = (call: StepToolCall) => {
        if (!workflowId) return;
        passedOn += 1;
        passing = passing
          .then(() => tellWorkflow(workflowId, 'toolCall', { turnId, step, call }))
          // The workflow applies whatever was not passed on when the step ends, so this loses nothing.
          .catch((error) => console.warn('[activities] could not pass a tool call on', error));
      };

      try {
        // A retry ends whatever the failed attempt left open before it streams the step again.
        if (attempt > 1) await adaptor.send({ type: 'abort' }, { headers: { ...headers } });

        const result = streamText({
          model: resolveModel(input.modelId),
          system: input.system,
          messages: input.messages,
          tools: input.keepsNotes ? agentTools : canvasTools,
          toolChoice: input.allowTools ? 'auto' : 'none',
          abortSignal: signal,
        });

        // The model's stream is read twice. One reading passes each tool call to the workflow the
        // moment the model has finished writing it. The other publishes the stream to the channel,
        // which is slower: the pipe waits for Ably to acknowledge several publishes for each
        // call. Read apart, the slow one does not hold the tool calls back.
        const [forWorkflow, forChannel] = result.stream.tee();
        const readingCalls = (async () => {
          for await (const part of forWorkflow as unknown as AsyncIterable<{ type: string; toolCallId?: string; toolName?: string; input?: unknown; invalid?: boolean }>) {
            // A call whose input does not fit its tool is refused by the SDK, and is not passed on.
            if (part.type === 'tool-call' && !part.invalid && part.toolCallId && part.toolName) {
              passOn({ toolCallId: part.toolCallId, toolName: part.toolName, input: part.input });
            }
          }
        })().catch(() => undefined);
        const chunks = toUIMessageStream({
          stream: forChannel as typeof result.stream,
          generateMessageId: () => stepMessageId(turnId, step),
          // The default hides the cause. This text only reaches the worker's logs and Temporal.
          onError: (error) => (error instanceof Error ? error.message : String(error)),
        });
        const { serial } = await adaptor.pipe(withoutToolInputAsItStreams(failOnErrorChunk(chunks)), { signal, headers: { ...headers } });
        await readingCalls;
        await passing;

        const [text, toolCalls, response, finishReason] = await Promise.all([
          result.text,
          result.toolCalls,
          result.response,
          result.finishReason,
        ]);
        return {
          text,
          toolCalls: toolCalls.map(({ toolCallId, toolName, input: toolInput }) => ({
            toolCallId,
            toolName,
            input: toolInput,
          })),
          responseMessages: response.messages,
          finishReason,
          serial,
        };
      } catch (error) {
        await passing;
        // Temporal cancelled the activity, so report the cancel rather than the error it caused.
        if (signal.aborted) throw signal.reason;
        // The workflow has applied the calls that were passed on. A second attempt would have the
        // model write them again, and they would be applied twice. So this step is not retried:
        // the workflow goes on from what was done.
        if (passedOn > 0) {
          throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error), 'StepFailedPartWay');
        }
        throw error;
      } finally {
        clearInterval(heartbeat);
        channel.release();
      }
    },

    /**
     * Asks the model one question and returns its whole answer. Nothing goes to a channel: an agent
     * uses it to decide whether a change to the canvas is its business, before it takes a turn.
     */
    async askModel({ system, prompt, modelId }: { system: string; prompt: string; modelId?: string }): Promise<string> {
      const context = Context.current();
      const heartbeat = setInterval(() => context.heartbeat(), 1000);
      try {
        const result = streamText({ model: resolveModel(modelId), system, prompt, abortSignal: context.cancellationSignal });
        return await result.text;
      } catch (error) {
        if (context.cancellationSignal.aborted) throw context.cancellationSignal.reason;
        throw error;
      } finally {
        clearInterval(heartbeat);
      }
    },

    /**
     * Watches the canvas for the workflow that started this activity, which is the canvas's own,
     * and signals that workflow each time the shapes or the background change. The workflow tells
     * the agents on the canvas. So a canvas has one subscription, however many agents are on it.
     *
     * It has no end of its own: it runs until the workflow cancels it, which it does when the
     * last agent is removed. Temporal starts it again on another worker if this one stops
     * heartbeating.
     *
     * It says only that something changed. An agent reads the canvas and works out what, so a
     * change made while no watch was in place is not lost: each watch starts by reporting a change.
     */
    async watchCanvas({ canvasChannelName }: { canvasChannelName: string }): Promise<void> {
      const context = Context.current();
      const workflowId = context.info.workflowExecution?.workflowId;
      if (!workflowId) throw new Error('watchCanvas has to be started by a workflow');
      // The worker's Temporal client is only within reach while the activity's own code runs, and
      // the workflow is told from a timer, later. So it is taken now.
      const temporal = signalWorkflow ? undefined : getClient();
      const signal = signalWorkflow ?? (async (id: string, name: string) => void (await temporal!.workflow.getHandle(id).signal(name)));

      const tellWorkflow = () =>
        signal(workflowId, 'canvasChanged').catch((error) => console.warn('[activities] could not report a change to the canvas', error));

      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = await watcher.watch(canvasChannelName, () => {
        // A drag or a line of typing is many small changes. Report them once, when they pause.
        clearTimeout(timer);
        timer = setTimeout(tellWorkflow, WATCH_DEBOUNCE_MS);
      });
      const heartbeat = setInterval(() => context.heartbeat(), 5000);
      try {
        await tellWorkflow();
        // Never resolves. It rejects when the workflow cancels the activity, or the worker shuts down.
        await context.cancelled;
      } finally {
        clearInterval(heartbeat);
        clearTimeout(timer);
        stop();
      }
    },

    /** Ends a step's response on the channel after its activity has failed for good. */
    async abortStep({
      channelName,
      turnId,
      step,
    }: {
      channelName: string;
      turnId: string;
      step: number;
    }): Promise<{ serial?: string }> {
      const channel = pool.get(channelName);
      try {
        const { serial } = await vercelAdaptor(channel).send({ type: 'abort' }, { headers: { requestId: turnId, step } });
        return { serial };
      } finally {
        channel.release();
      }
    },

    /**
     * Computes the object id for a new shape. The workflow then creates the shape with
     * `mapCreateWithObjectId`, which Ably deduplicates on retry, unlike a plain `mapCreate`.
     */
    async prepareShapeCreate({
      channelName,
      entries,
    }: {
      channelName: string;
      entries: Record<string, { data: ObjectValue }>;
    }): Promise<{ objectId: string; nonce: string; initialValue: string }> {
      return objectIds.generateMapId(channelName, entries);
    },
  };
}

/**
 * The AI SDK reports a model failure as an `error` chunk and then ends the stream normally.
 * Throwing instead fails the activity, so Temporal retries the step.
 */
/**
 * Leaves out the chunks that carry a tool call's input as the model writes it. The whole call still
 * goes to the channel, once, when it is complete. Each of those chunks is a publish the pipe waits
 * for, and nothing reads them: the chat shows what a call did, from the action the workflow
 * publishes when it has applied it.
 */
async function* withoutToolInputAsItStreams<T extends { type: string }>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  for await (const chunk of stream) {
    if (chunk.type === 'tool-input-start' || chunk.type === 'tool-input-delta') continue;
    yield chunk;
  }
}

async function* failOnErrorChunk<T extends { type: string }>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  for await (const chunk of stream) {
    if (chunk.type === 'error') {
      throw new Error(`Model stream failed: ${(chunk as { errorText?: string }).errorText ?? 'unknown error'}`);
    }
    yield chunk;
  }
}
