/**
 * The Ask AI tool's popover: adds an agent to the canvas where you clicked. What you tell it here
 * is its job, and becomes the first message of your chat with it.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../../shared/canvas';
import type { AgentSuggestion } from '../../shared/suggestions';
import { COMPACT_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { SparkleIcon } from './AvatarStack';
import { DEFAULT_MODEL_ID, ModelPicker } from './ModelPicker';

interface Props {
  point: { x: number; y: number };
  scale: number;
  defaultName: string;
  /** Asks for agents that would suit the canvas as it is. Resolves with none when there are none to be had. */
  loadSuggestions(signal: AbortSignal): Promise<AgentSuggestion[]>;
  onAdd(name: string, job: string, model: string): void;
  onClose(): void;
}

const WIDTH = 320;
const HEIGHT_ESTIMATE = 470;
/** Offered when no suggestions could be made from the canvas. Each keeps the name in the form. */
const FALLBACK_JOBS = [
  'Draw a small house with a garden next to you',
  'Tidy the canvas: line the shapes up in a neat row',
  'Label every shape with a short description',
];

export function AgentCreator({ point, scale, defaultName, loadSuggestions, onAdd, onClose }: Props) {
  const [name, setName] = useState(defaultName);
  const [job, setJob] = useState('');
  const [model, setModel] = useState(DEFAULT_MODEL_ID);
  const jobField = useRef<HTMLTextAreaElement>(null);
  /** Undefined while the canvas is being read. Empty when nothing could be suggested from it. */
  const [suggestions, setSuggestions] = useState<AgentSuggestion[]>();

  useEffect(() => {
    jobField.current?.focus();
  }, []);

  // The suggestions are for the canvas as it is when the form opens.
  useEffect(() => {
    const abort = new AbortController();
    loadSuggestions(abort.signal).then((found) => {
      if (!abort.signal.aborted) setSuggestions(found);
    });
    return () => abort.abort();
    // Only when the form opens: it is made again for each place an agent is put.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // In a small window the canvas is smaller than this form, so the form sits along the bottom of the window.
  const compact = useMediaQuery(COMPACT_QUERY);

  // Sit beside the point, so the agent's preview stays visible, and stay inside the frame.
  const left = Math.min(Math.max(point.x * scale + 44, 8), Math.max(8, CANVAS_WIDTH * scale - WIDTH - 8));
  const top = Math.min(Math.max(point.y * scale - 60, 8), Math.max(8, CANVAS_HEIGHT * scale - HEIGHT_ESTIMATE - 8));

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (job.trim()) onAdd(name.trim() || defaultName, job.trim(), model);
  };

  return (
    <form
      data-testid="agent-creator"
      onSubmit={submit}
      className={`z-20 rounded-xl border border-violet-200 bg-white p-3 shadow-xl ring-1 ring-violet-100 ${
        compact ? 'fixed inset-x-2 bottom-2 mx-auto max-h-[calc(100dvh-1rem)] max-w-md overflow-y-auto' : 'absolute'
      }`}
      style={compact ? undefined : { left, top, width: WIDTH }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-violet-700">
          <SparkleIcon className="h-3.5 w-3.5" />
          Add an agent here
        </p>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <label className="mb-2 block">
        <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value.slice(0, 24))}
          data-testid="agent-name"
          className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-violet-500"
        />
      </label>

      <div className="mb-2">
        <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Model</span>
        <ModelPicker value={model} onChange={setModel} label="Model for the new agent" testId="agent-model" />
      </div>

      <label className="block">
        <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Its job</span>
        <textarea
          ref={jobField}
          value={job}
          onChange={(event) => setJob(event.target.value.slice(0, 1000))}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
            if (event.key === 'Enter' && !event.shiftKey) submit(event);
          }}
          rows={3}
          placeholder="What should this agent do?"
          data-testid="agent-job"
          className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
        />
      </label>

      <div className="mt-2" data-testid="agent-suggestions" data-state={suggestions === undefined ? 'loading' : suggestions.length > 0 ? 'ready' : 'fallback'}>
        <p className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
          {suggestions === undefined ? 'Reading the canvas for ideas…' : suggestions.length > 0 ? 'Ideas for this canvas' : 'Ideas'}
        </p>
        <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
          {suggestions === undefined &&
            [0, 1, 2].map((index) => <div key={index} className="h-9 shrink-0 animate-pulse rounded-lg bg-violet-50" aria-hidden="true" />)}
          {suggestions?.map((suggestion) => (
            <button
              key={suggestion.name}
              type="button"
              onClick={() => {
                setName(suggestion.name.slice(0, 24));
                setJob(suggestion.job);
                jobField.current?.focus();
              }}
              data-testid="agent-suggestion"
              className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-left text-xs text-violet-800 hover:bg-violet-100"
            >
              <span className="font-semibold">{suggestion.name}</span>
              <span className="text-violet-400"> · </span>
              {suggestion.job}
            </button>
          ))}
          {suggestions?.length === 0 &&
            FALLBACK_JOBS.map((fallback) => (
              <button
                key={fallback}
                type="button"
                onClick={() => {
                  setJob(fallback);
                  jobField.current?.focus();
                }}
                data-testid="agent-suggestion"
                className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-left text-xs text-violet-800 hover:bg-violet-100"
              >
                {fallback}
              </button>
            ))}
        </div>
      </div>

      <button
        type="submit"
        disabled={!job.trim()}
        data-testid="agent-add"
        className="mt-3 w-full rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-40"
      >
        Add agent
      </button>
    </form>
  );
}
