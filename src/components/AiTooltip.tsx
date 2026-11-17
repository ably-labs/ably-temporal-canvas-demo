/** The AI tool's tooltip: a prompt for the agent about whatever was clicked, with suggestions. */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, describeShape, type Shape } from '../../shared/canvas';
import { SparkleIcon } from './AvatarStack';

export type AiTarget = { type: 'shape'; shapeId: string } | { type: 'point'; x: number; y: number };

interface Props {
  target: AiTarget;
  /** The clicked shape, when the target is one. */
  shape?: Shape;
  scale: number;
  onAsk(text: string): void;
  onClose(): void;
}

const WIDTH = 300;
const HEIGHT_ESTIMATE = 150;
const SUGGESTIONS = {
  shape: ['Make it red', 'Make it twice as big', 'Turn it into a circle', 'Add a matching shape next to it'],
  point: ['Draw a house here', 'Add three sticky notes with ideas', 'Draw a smiley face here'],
};

export function AiTooltip({ target, shape, scale, onAsk, onClose }: Props) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const key = target.type === 'shape' ? target.shapeId : `${target.x},${target.y}`;

  useEffect(() => {
    setText('');
    input.current?.focus();
  }, [key]);

  if (target.type === 'shape' && !shape) return null;

  // Anchor below the shape or the clicked point, flip above near the bottom, and stay in the frame.
  const anchorX = shape ? shape.x + shape.width / 2 : (target as { x: number }).x;
  const bottom = shape ? shape.y + shape.height : (target as { y: number }).y;
  const topEdge = shape ? shape.y : (target as { y: number }).y;
  const left = Math.min(Math.max(anchorX * scale - WIDTH / 2, 8), Math.max(8, CANVAS_WIDTH * scale - WIDTH - 8));
  const flip = bottom * scale + 14 + HEIGHT_ESTIMATE > CANVAS_HEIGHT * scale;
  const top = flip ? topEdge * scale - 14 : bottom * scale + 14;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (value) onAsk(value);
  };

  return (
    <div
      data-testid="ai-tooltip"
      data-target={target.type}
      className="absolute z-20 rounded-xl border border-violet-200 bg-white p-3 shadow-xl ring-1 ring-violet-100"
      style={{ left, top, width: WIDTH, transform: flip ? 'translateY(-100%)' : undefined }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-violet-700">
          <SparkleIcon className="h-3.5 w-3.5" />
          {shape ? `Ask about this ${describeShape(shape)}` : 'Ask about this spot'}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <form onSubmit={submit} className="flex gap-2">
        <input
          ref={input}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && onClose()}
          placeholder={shape ? 'What should change?' : 'What should the agent draw here?'}
          aria-label="Ask the agent"
          data-testid="ai-prompt"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
        />
        <button
          type="submit"
          disabled={!text.trim()}
          data-testid="ai-ask"
          className="rounded-lg bg-violet-600 px-3 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-40"
        >
          Ask
        </button>
      </form>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {SUGGESTIONS[shape ? 'shape' : 'point'].map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => onAsk(suggestion)}
            data-testid="ai-suggestion"
            className="rounded-full bg-violet-50 px-2.5 py-1 text-xs text-violet-700 hover:bg-violet-100"
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}
