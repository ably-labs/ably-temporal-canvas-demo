/**
 * The agent's side of the canvas channel, as a list of turns.
 *
 * The turns come from two places, as in AI Transport's history model:
 *   - The stored conversation, which the canvas's workflow keeps and the app loads before it
 *     mounts this hook.
 *   - The channel, rewound to the stored conversation's serial. Ably delivers every message
 *     after that serial as the channel attaches, including a reply that is still streaming,
 *     and then live messages, through one subscription and in channel order.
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
import type {
  ActionEvent,
  PromptTarget,
  PromptUser,
  StoredConversation,
  StreamHeaders,
  TurnEvent,
} from '../../shared/protocol';
import { feedFromStored, reduceFeed, type Turn, turnsOf } from '../lib/feed';
import { createMerge } from '../lib/merge';

export type { Turn } from '../lib/feed';

const textOf = (message: UIMessage): string =>
  message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

export interface AgentFeed {
  turns: Turn[];
  /** Shows a prompt at once, before the channel echoes it back. */
  addLocalPrompt(prompt: { id: string; text: string; user: PromptUser; target: PromptTarget }): void;
  markFailed(turnId: string, error: string): void;
}

export function useAgentFeed(channelName: string, stored: StoredConversation): AgentFeed {
  const client = usePubSubClient();
  const [state, dispatch] = useReducer(reduceFeed, stored, feedFromStored);

  useEffect(() => {
    // The newest attempt seen for each activity. Messages from an older attempt are dropped,
    // because a failed attempt can still be publishing after Temporal has started its retry.
    const attempts = new Map<string, number>();
    const merge = createMerge((key, message) => {
      const [turnId, step] = key.split('|');
      dispatch({ type: 'step', turnId, step: Number(step), text: textOf(message) });
    });

    // A new decoder for each run of the effect: one from an earlier run has already seen the
    // messages the rewind delivers again, and would drop their text.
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

    // Subscribe before the channel attaches, because the rewound messages arrive as it attaches.
    // Under ChannelProvider, subscribing does not attach the channel, so attach it afterwards.
    const channel = client.channels.get(channelName);
    channel
      .subscribe(onMessage)
      .then(() => channel.attach())
      .catch((error) => console.error('[feed] subscribe failed', error));
    return () => channel.unsubscribe(onMessage);
  }, [client, channelName]);

  return {
    turns: turnsOf(state),
    addLocalPrompt: (prompt) => dispatch({ type: 'prompt', ...prompt }),
    markFailed: (turnId, error) => dispatch({ type: 'turn', event: { turnId, status: 'failed', error } }),
  };
}
