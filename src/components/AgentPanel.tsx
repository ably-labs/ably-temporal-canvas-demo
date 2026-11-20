/** A chat with one agent: who asked for what, the streamed reply, and the actions it took. */
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { Starter } from '../../shared/starters';
import type { Turn } from '../hooks/useAgentFeed';

interface Props {
  turns: Turn[];
  /** Shown before anything has been said. */
  emptyHint: ReactNode;
  placeholder: string;
  /** How many shapes are selected. A message refers to them. */
  selectedCount: number;
  /** Ready-made requests, offered as buttons above the message box. Pressing one sends it. */
  starters?: readonly Starter[];
  onAsk(text: string): void;
}

function targetLabel(turn: Turn): string {
  const { target } = turn;
  if (target?.type === 'shapes') return target.shapeIds.length === 1 ? 'about a shape' : `about ${target.shapeIds.length} shapes`;
  if (target?.type === 'point') return 'at a point';
  return 'about the canvas';
}

export function AgentPanel({ turns, emptyHint, placeholder, selectedCount, starters, onAsk }: Props) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, last?.reply, last?.actions.length, last?.status]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText('');
    onAsk(value);
  };

  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" data-testid="chat">
        {turns.length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">{emptyHint}</p>}
        {turns.map((turn) => (
          <article key={turn.id} className="space-y-2" data-testid="turn" data-status={turn.status}>
            {turn.trigger === 'change' ? (
              // The agent started this turn itself: nobody asked, the canvas changed. It may do nothing about it.
              <div className="rounded-lg border border-dashed border-violet-300 bg-violet-50 px-3 py-2 text-xs text-violet-900" data-testid="turn-noticed">
                <p className="mb-0.5 flex items-center gap-1 font-semibold">
                  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                    <path d="M1.5 10S4.5 4 10 4s8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z" strokeLinejoin="round" />
                    <circle cx="10" cy="10" r="2.5" />
                  </svg>
                  The canvas changed
                </p>
                <p data-testid="turn-prompt">{turn.prompt ?? '…'}</p>
              </div>
            ) : (
              <div className="ml-6 rounded-2xl rounded-tr-sm bg-slate-900 px-3 py-2 text-sm text-white">
                <p className="mb-0.5 text-[11px] font-medium text-slate-300">
                  {turn.user?.name ?? 'Someone'} · {targetLabel(turn)}
                </p>
                <p data-testid="turn-prompt">{turn.prompt ?? '…'}</p>
              </div>
            )}

            {turn.actions.length > 0 && (
              <ul className="space-y-1">
                {turn.actions.map((action) => (
                  <li
                    key={action.toolCallId}
                    data-testid="turn-action"
                    data-ok={action.ok}
                    className={`flex items-start gap-1.5 rounded-md px-2 py-1 text-xs ${
                      action.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    <span aria-hidden="true">{action.ok ? '✓' : '!'}</span>
                    <span>{action.summary}</span>
                  </li>
                ))}
              </ul>
            )}

            {(turn.reply || turn.status === 'running' || turn.status === 'pending') && (
              <div className="mr-6 rounded-2xl rounded-tl-sm bg-slate-100 px-3 py-2 text-sm text-slate-800">
                <span data-testid="turn-reply">{turn.reply}</span>
                {turn.status !== 'completed' && turn.status !== 'failed' && (
                  <span className="stream-caret ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 rounded-sm bg-violet-500" />
                )}
              </div>
            )}

            {turn.status === 'failed' && (
              <p className="rounded-md bg-red-50 px-2 py-1 text-xs text-red-700" data-testid="turn-error">
                The agent could not finish: {turn.error ?? 'unknown error'}
              </p>
            )}
          </article>
        ))}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="border-t border-slate-200 p-3">
        {starters && starters.length > 0 && (
          <div className="mb-2" data-testid="starters">
            <p className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Set up the canvas</p>
            <div className="flex flex-wrap gap-1.5">
              {starters.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  title={starter.prompt}
                  onClick={() => onAsk(starter.prompt)}
                  data-testid="starter"
                  className="rounded-full bg-violet-50 px-2.5 py-1 text-xs text-violet-700 hover:bg-violet-100"
                >
                  {starter.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {selectedCount > 0 && (
          <p className="mb-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs text-blue-800" data-testid="target-chip">
            <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
            About the {selectedCount === 1 ? 'selected shape' : `${selectedCount} selected shapes`}
          </p>
        )}
        <div className="flex gap-2">
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={placeholder}
            aria-label="Message the agent"
            data-testid="chat-input"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
          />
          <button
            type="submit"
            disabled={!text.trim()}
            data-testid="chat-send"
            className="rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </form>
    </>
  );
}
