/**
 * Activity code. It runs on the worker, which holds the Ably API key and the model credentials.
 *
 * The activities are a factory over their dependencies, which is Temporal's pattern for sharing
 * clients between activities. A test passes a fake pool or a mock model.
 */
import { Context } from '@temporalio/activity';
import { type LanguageModel, type ModelMessage, streamText, toUIMessageStream, type UIMessage } from 'ai';
import { vercelAdaptor } from '@ably/ai-transport/vercel';
import type { RealtimeChannelPool } from '@ably/pubsub-server';
import type { ObjectValue } from '../shared/agent-actions.js';
import type { PromptInput, StreamHeaders } from '../shared/protocol.js';
import { canvasTools } from './tools.js';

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
}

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

export function createActivities({ pool, objectIds, resolveModel }: ActivityDeps) {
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

      try {
        // A retry ends whatever the failed attempt left open before it streams the step again.
        if (attempt > 1) await adaptor.send({ type: 'abort' }, { headers: { ...headers } });

        const result = streamText({
          model: resolveModel(input.modelId),
          system: input.system,
          messages: input.messages,
          tools: canvasTools,
          toolChoice: input.allowTools ? 'auto' : 'none',
          abortSignal: signal,
        });

        const chunks = toUIMessageStream({
          stream: result.stream,
          generateMessageId: () => stepMessageId(turnId, step),
          // The default hides the cause. This text only reaches the worker's logs and Temporal.
          onError: (error) => (error instanceof Error ? error.message : String(error)),
        });
        const { serial } = await adaptor.pipe(failOnErrorChunk(chunks), { signal, headers: { ...headers } });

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
        // Temporal cancelled the activity, so report the cancel rather than the error it caused.
        if (signal.aborted) throw signal.reason;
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
async function* failOnErrorChunk<T extends { type: string }>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  for await (const chunk of stream) {
    if (chunk.type === 'error') {
      throw new Error(`Model stream failed: ${(chunk as { errorText?: string }).errorText ?? 'unknown error'}`);
    }
    yield chunk;
  }
}
