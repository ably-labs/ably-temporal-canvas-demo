/** The agent's activity: who asked for what, the streamed reply, and the actions it took. */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { Turn } from '../hooks/useAgentFeed';
import { SparkleIcon } from './AvatarStack';

interface Props {
  turns: Turn[];
  busy: boolean;
  onAsk(text: string): void;
}

function targetLabel(turn: Turn): string {
  if (turn.target?.type === 'shape') return 'about a shape';
  if (turn.target?.type === 'point') return 'at a point';
  return 'about the canvas';
}

export function AgentPanel({ turns, busy, onAsk }: Props) {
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
    <aside className="flex w-[340px] shrink-0 flex-col border-l border-slate-200 bg-white" data-testid="agent-panel">
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
        <span className="grid h-7 w-7 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white">
          <SparkleIcon className="h-3.5 w-3.5" />
        </span>
        <div className="leading-tight">
          <h2 className="text-sm font-semibold">Canvas Agent</h2>
          <p className="text-xs text-slate-500" data-testid="agent-status">
            {busy ? 'Working…' : 'Idle'}
          </p>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {turns.length === 0 && (
          <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">
            Choose Ask AI in the toolbar, then click a shape or an empty spot to ask the agent about it. Everyone on the
            canvas sees the request, the reply and the edits as they happen.
          </p>
        )}
        {turns.map((turn) => (
          <article key={turn.id} className="space-y-2" data-testid="turn" data-status={turn.status}>
            <div className="ml-6 rounded-2xl rounded-tr-sm bg-slate-900 px-3 py-2 text-sm text-white">
              <p className="mb-0.5 text-[11px] font-medium text-slate-300">
                {turn.user?.name ?? 'Someone'} · {targetLabel(turn)}
              </p>
              <p data-testid="turn-prompt">{turn.prompt ?? '…'}</p>
            </div>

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

      <form onSubmit={submit} className="flex gap-2 border-t border-slate-200 p-3">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Ask about the whole canvas…"
          aria-label="Ask the agent about the whole canvas"
          data-testid="panel-prompt"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
        />
        <button
          type="submit"
          disabled={!text.trim()}
          className="rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-40"
        >
          Ask
        </button>
      </form>
    </aside>
  );
}
