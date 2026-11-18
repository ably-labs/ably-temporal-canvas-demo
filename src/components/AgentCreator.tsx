/**
 * The Ask AI tool's popover: adds an agent to the canvas where you clicked. What you tell it here
 * is its job, and becomes the first message of your chat with it.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../../shared/canvas';
import { COMPACT_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { SparkleIcon } from './AvatarStack';
import { DEFAULT_MODEL_ID, ModelPicker } from './ModelPicker';

interface Props {
  point: { x: number; y: number };
  scale: number;
  defaultName: string;
  onAdd(name: string, job: string, model: string): void;
  onClose(): void;
}

const WIDTH = 320;
const HEIGHT_ESTIMATE = 395;
const SUGGESTIONS = [
  'Draw a small house with a garden next to you',
  'Tidy the canvas: line the shapes up in a neat row',
  'Label every shape with a short description',
];

export function AgentCreator({ point, scale, defaultName, onAdd, onClose }: Props) {
  const [name, setName] = useState(defaultName);
  const [job, setJob] = useState('');
  const [model, setModel] = useState(DEFAULT_MODEL_ID);
  const jobField = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    jobField.current?.focus();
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

      <div className="mt-2 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => {
              setJob(suggestion);
              jobField.current?.focus();
            }}
            data-testid="agent-suggestion"
            className="rounded-full bg-violet-50 px-2.5 py-1 text-left text-xs text-violet-700 hover:bg-violet-100"
          >
            {suggestion}
          </button>
        ))}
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
