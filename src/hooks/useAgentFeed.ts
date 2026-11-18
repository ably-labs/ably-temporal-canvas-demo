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

export interface AgentFeedOptions {
  /**
   * The hook owns the channel: it sets the rewind itself, and detaches when it unmounts. An agent's
   * chat channel is used this way. The canvas channel is not: `ChannelProvider` sets its options,
   * and it stays attached for the canvas state.
   */
  ownsChannel?: boolean;
}

/**
 * Channels this hook owns that are still detaching, by name. Opening a chat again, or React
 * running an effect twice in development, must wait for the detach before it attaches, or the
 * attach is rejected by the detach it overlaps.
 */
const detaching = new Map<string, Promise<unknown>>();

/** How many messages to replay on a chat channel when there is no stored serial to rewind to. */
const REWIND_WITHOUT_SERIAL = '100';

export function useAgentFeed(channelName: string, stored: StoredConversation, options: AgentFeedOptions = {}): AgentFeed {
  const client = usePubSubClient();
  const { ownsChannel = false } = options;
  const storedSerial = stored.serial;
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
        const metadata = event.message.metadata as { user?: PromptUser; target?: PromptTarget; trigger?: 'change' } | undefined;
        dispatch({
          type: 'prompt',
          id: event.message.id,
          text: textOf(event.message as UIMessage),
          user: metadata?.user,
          target: metadata?.target,
          trigger: metadata?.trigger,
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
    let channel = client.channels.get(channelName);
    let closed = false;
    const open = async () => {
      if (ownsChannel) {
        await detaching.get(channelName);
        if (closed) return;
        // Rewind to the stored serial. An agent that was added a moment ago has no stored serial
        // yet, and may already have published: replay its channel from the start instead, which
        // is safe because the channel holds nothing but this agent's chat.
        const channelOptions = { params: { rewind: storedSerial ?? REWIND_WITHOUT_SERIAL } };
        try {
          channel = client.channels.get(channelName, channelOptions);
        } catch {
          await channel.setOptions(channelOptions);
        }
      }
      if (closed) return;
      await channel.subscribe(onMessage);
      await channel.attach();
    };
    open().catch((error) => {
      if (!closed) console.error('[feed] subscribe failed', error);
    });

    return () => {
      closed = true;
      channel.unsubscribe(onMessage);
      // Detach, so the channel rewinds again the next time this agent's chat is opened.
      if (ownsChannel) {
        const done = channel.detach().catch(() => undefined);
        detaching.set(channelName, done);
        done.then(() => {
          if (detaching.get(channelName) === done) detaching.delete(channelName);
        });
      }
    };
  }, [client, channelName, ownsChannel, storedSerial]);

  return {
    turns: turnsOf(state),
    addLocalPrompt: (prompt) => dispatch({ type: 'prompt', ...prompt }),
    markFailed: (turnId, error) => dispatch({ type: 'turn', event: { turnId, status: 'failed', error } }),
  };
}
