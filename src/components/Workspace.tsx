import { useCallback, useEffect, useState } from 'react';
import { useSpace } from '@ably/spaces/react';
import type { PromptTarget, StoredConversation } from '../../shared/protocol';
import { useAgentFeed } from '../hooks/useAgentFeed';
import { useCanvas } from '../hooks/useCanvas';
import { sendPrompt } from '../lib/api';
import type { Identity } from '../lib/identity';
import { AgentPanel } from './AgentPanel';
import { AvatarStack } from './AvatarStack';
import { Canvas } from './Canvas';

interface Props {
  canvasId: string;
  channelName: string;
  identity: Identity;
  /** The conversation the canvas's workflow has stored. The channel is rewound to its serial. */
  stored: StoredConversation;
  loadError?: string;
}

export function Workspace({ canvasId, channelName, identity, stored, loadError }: Props) {
  // The feed subscribes to the channel before `useCanvas` attaches it, so the rewind is not missed.
  const feed = useAgentFeed(channelName, stored);
  const canvas = useCanvas();
  const { space } = useSpace();
  const [notice, setNotice] = useState<string | null>(
    loadError ? `Earlier agent activity could not be loaded: ${loadError}` : null,
  );

  // Enter the space, so this user appears in everyone's avatar stack and can share a cursor.
  useEffect(() => {
    if (!space) return;
    space.enter({ name: identity.name, color: identity.color, kind: 'user' }).catch((error) => {
      console.error('[space] enter failed', error);
    });
    return () => {
      space.leave().catch(() => undefined);
    };
  }, [space, identity]);

  const askAgent = useCallback(
    async (text: string, target: PromptTarget) => {
      const id = crypto.randomUUID();
      feed.addLocalPrompt({ id, text, target, user: { clientId: identity.clientId, name: identity.name } });
      try {
        await sendPrompt(canvasId, identity, text, target, id);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The request failed';
        feed.markFailed(id, message);
        setNotice(message);
      }
    },
    [canvasId, identity, feed],
  );

  const busy = feed.turns.some((turn) => turn.status === 'running' || turn.status === 'pending');

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
        <div className="flex items-center gap-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-slate-900 text-sm font-semibold text-white">C</div>
          <div className="leading-tight">
            <h1 className="text-sm font-semibold">Shared canvas</h1>
            <p className="text-xs text-slate-500" data-testid="canvas-id">
              {canvasId} · {canvas.canvas.shapes.length} shape{canvas.canvas.shapes.length === 1 ? '' : 's'}
            </p>
          </div>
        </div>
        <AvatarStack selfClientId={identity.clientId} />
      </header>

      {(notice || canvas.error) && (
        <div className="flex items-center justify-between bg-red-50 px-4 py-2 text-sm text-red-800" role="alert">
          <span>{notice ?? `Canvas state is unavailable: ${canvas.error}`}</span>
          {notice && (
            <button className="font-medium underline" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="canvas-surround relative min-w-0 flex-1 p-6">
          <Canvas api={canvas} identity={identity} onAsk={askAgent} />
        </main>
        <AgentPanel turns={feed.turns} busy={busy} onAsk={(text) => askAgent(text, { type: 'canvas' })} />
      </div>
    </div>
  );
}
