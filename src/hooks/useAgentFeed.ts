/**
 * The agent's side of the canvas channel, as a list of turns.
 *
 * Three kinds of message share the channel with the LiveObjects state:
 *   - AI Transport messages, which a decoder turns back into AI SDK chunks: the user's prompt and
 *     the agent's streamed reply, one response per model step.
 *   - `canvas.action`, which the workflow publishes after it applies each tool call.
 *   - `canvas.turn`, which the workflow publishes when a turn starts and ends.
 */
import { useEffect, useReducer } from 'react';
import type { UIMessage, UIMessageChunk } from 'ai';
import { vercelDecoder } from '@ably/ai-transport/vercel';
import type { InboundMessage } from '@ably/pubsub-device';
import { usePubSubClient } from '@ably/pubsub-device/react';
import { ACTION_MESSAGE_NAME, TURN_MESSAGE_NAME } from '../../shared/config';
import type { ActionEvent, PromptTarget, PromptUser, StreamHeaders, TurnEvent } from '../../shared/protocol';
import { createMerge } from '../lib/merge';

export interface Turn {
  id: string;
  user?: PromptUser;
  target?: PromptTarget;
  prompt?: string;
  /** The reply so far, across the turn's model steps. */
  reply: string;
  actions: ActionEvent[];
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
}

type FeedAction =
  | { type: 'prompt'; id: string; text: string; user?: PromptUser; target?: PromptTarget; local?: boolean }
  | { type: 'step'; turnId: string; step: number; text: string }
  | { type: 'action'; event: ActionEvent }
  | { type: 'turn'; event: TurnEvent };

interface FeedState {
  order: string[];
  turns: Record<string, Turn>;
  steps: Record<string, Record<number, string>>;
}

const emptyTurn = (id: string): Turn => ({ id, reply: '', actions: [], status: 'pending' });

function reduce(state: FeedState, action: FeedAction): FeedState {
  const id = action.type === 'prompt' ? action.id : action.type === 'step' ? action.turnId : action.event.turnId;
  const turn = state.turns[id] ?? emptyTurn(id);
  const order = state.turns[id] ? state.order : [...state.order, id];
  let next: Turn = turn;
  let steps = state.steps;

  switch (action.type) {
    case 'prompt':
      next = { ...turn, prompt: action.text, user: action.user ?? turn.user, target: action.target ?? turn.target };
      break;
    case 'step': {
      const turnSteps = { ...state.steps[id], [action.step]: action.text };
      steps = { ...state.steps, [id]: turnSteps };
      const reply = Object.keys(turnSteps)
        .map(Number)
        .sort((a, b) => a - b)
        .map((step) => turnSteps[step].trim())
        .filter(Boolean)
        .join(' ');
      next = { ...turn, reply, status: turn.status === 'pending' ? 'running' : turn.status };
      break;
    }
    case 'action':
      if (turn.actions.some((existing) => existing.toolCallId === action.event.toolCallId)) return state;
      next = { ...turn, actions: [...turn.actions, action.event] };
      break;
    case 'turn':
      next = {
        ...turn,
        status: action.event.status === 'started' ? 'running' : action.event.status,
        error: action.event.error,
      };
      break;
  }
  return { order, turns: { ...state.turns, [id]: next }, steps };
}

const textOf = (message: UIMessage): string =>
  message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

export interface AgentFeed {
  turns: Turn[];
  /** Shows a prompt at once, before the channel echoes it back. */
  addLocalPrompt(prompt: { id: string; text: string; user: PromptUser; target: PromptTarget }): void;
  markFailed(turnId: string, error: string): void;
}

export function useAgentFeed(channelName: string): AgentFeed {
  const client = usePubSubClient();
  const [state, dispatch] = useReducer(reduce, { order: [], turns: {}, steps: {} });

  useEffect(() => {
    // The newest attempt seen for each activity. Messages from an older attempt are dropped,
    // because a failed attempt can still be publishing after Temporal has started its retry.
    const attempts = new Map<string, number>();
    const merge = createMerge((key, message) => {
      const [turnId, step] = key.split('|');
      dispatch({ type: 'step', turnId, step: Number(step), text: textOf(message) });
    });

    const decoder = vercelDecoder();
    decoder.onEvent(({ event, message }) => {
      if (!event) return;
      const headers = (message.extras?.headers ?? {}) as Partial<StreamHeaders>;
      if (event.type === 'user-message') {
        const metadata = event.message.metadata as { user?: PromptUser; target?: PromptTarget } | undefined;
        dispatch({
          type: 'prompt',
          id: event.message.id,
          text: textOf(event.message as UIMessage),
          user: metadata?.user,
          target: metadata?.target,
        });
        return;
      }
      if (!headers.requestId) return;
      if (headers.activityId !== undefined && headers.attempt !== undefined) {
        if (headers.attempt < (attempts.get(headers.activityId) ?? 0)) return;
        attempts.set(headers.activityId, headers.attempt);
      }
      merge(event as UIMessageChunk, `${headers.requestId}|${headers.step ?? 0}`);
    });
    decoder.onError((error) => console.warn('[feed] could not decode a message', error));

    const onMessage = (message: InboundMessage) => {
      if (message.name === ACTION_MESSAGE_NAME) dispatch({ type: 'action', event: message.data as ActionEvent });
      else if (message.name === TURN_MESSAGE_NAME) dispatch({ type: 'turn', event: message.data as TurnEvent });
      else decoder.receive(message);
    };

    const channel = client.channels.get(channelName);
    channel.subscribe(onMessage).catch((error) => console.error('[feed] subscribe failed', error));
    return () => channel.unsubscribe(onMessage);
  }, [client, channelName]);

  return {
    turns: state.order.map((id) => state.turns[id]),
    addLocalPrompt: (prompt) => dispatch({ type: 'prompt', ...prompt, local: true }),
    markFailed: (turnId, error) => dispatch({ type: 'turn', event: { turnId, status: 'failed', error } }),
  };
}
