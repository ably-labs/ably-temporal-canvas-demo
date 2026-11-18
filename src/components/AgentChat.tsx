/**
 * The chat with one agent on the canvas. Its conversation is stored in its own workflow, and its
 * live messages are on its own channel, so both are loaded when the chat is opened.
 */
import { useEffect, useState } from 'react';
import type { AgentActor } from '../../shared/canvas';
import type { PromptInput, PromptTarget, StoredConversation } from '../../shared/protocol';
import { useAgentFeed } from '../hooks/useAgentFeed';
import { channelNameForAgent } from '../lib/agents';
import { loadConversation, sendPrompt } from '../lib/api';
import type { Identity } from '../lib/identity';
import { promptUser } from '../lib/push';
import { AgentPanel } from './AgentPanel';

interface Props {
  canvasId: string;
  agent: AgentActor;
  identity: Identity;
  /** The job this browser has just given the agent, shown before the agent's channel echoes it. */
  firstPrompt?: PromptInput;
  target: PromptTarget;
  selectedCount: number;
  onError(message: string): void;
}

export function AgentChat(props: Props) {
  const { canvasId, agent } = props;
  const [stored, setStored] = useState<StoredConversation>();

  useEffect(() => {
    let cancelled = false;
    setStored(undefined);
    // An agent that was added a moment ago may have no workflow yet. That is an empty conversation.
    loadConversation(canvasId, agent.id).then(({ conversation }) => {
      if (!cancelled) setStored(conversation);
    });
    return () => {
      cancelled = true;
    };
  }, [canvasId, agent.id]);

  if (!stored) return <p className="flex-1 px-4 py-4 text-sm text-slate-400">Loading the conversation…</p>;
  return <LoadedChat {...props} stored={stored} />;
}

function LoadedChat({ canvasId, agent, identity, firstPrompt, target, selectedCount, onError, stored }: Props & { stored: StoredConversation }) {
  const feed = useAgentFeed(channelNameForAgent(canvasId, agent.id), stored, { ownsChannel: true });
  const { addLocalPrompt } = feed;

  useEffect(() => {
    if (firstPrompt) addLocalPrompt(firstPrompt);
    // Only when the chat opens: the prompt is then in the feed for good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ask = async (text: string) => {
    const prompt: PromptInput = {
      id: crypto.randomUUID(),
      text,
      target,
      user: promptUser(identity),
    };
    feed.addLocalPrompt(prompt);
    try {
      await sendPrompt(canvasId, prompt, agent.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The request failed';
      feed.markFailed(prompt.id, message);
      onError(message);
    }
  };

  return (
    <AgentPanel
      turns={feed.turns}
      emptyHint={`${agent.name} has not been asked anything yet.`}
      placeholder={`Message ${agent.name}…`}
      selectedCount={selectedCount}
      onAsk={ask}
    />
  );
}
