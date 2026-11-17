/** What you can do with the thing you clicked: edit it yourself, or ask the agent to. */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, PALETTE, type Shape, SHAPE_KINDS, type ShapeKind } from '../../shared/canvas';
import { SparkleIcon } from './AvatarStack';
import type { Selection } from './Canvas';

interface Props {
  selection: NonNullable<Selection>;
  shape?: Shape;
  scale: number;
  defaultColor: string;
  onClose(): void;
  onAsk(text: string): void;
  onAddShape(kind: ShapeKind, color: string): void;
  onColor(color: string): void;
  onText(text: string): void;
  onDelete(): void;
}

const POPOVER_WIDTH = 288;
const SUGGESTIONS = {
  shape: ['Make it red', 'Make it twice as big', 'Turn it into a circle'],
  point: ['Draw a house here', 'Add three sticky notes with ideas'],
};

const KIND_LABEL: Record<ShapeKind, string> = { rectangle: 'Rectangle', ellipse: 'Ellipse', triangle: 'Triangle', note: 'Note' };

export function CanvasPopover({ selection, shape, scale, defaultColor, onClose, onAsk, onAddShape, onColor, onText, onDelete }: Props) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const key = selection.type === 'shape' ? selection.shapeId : `${selection.x},${selection.y}`;

  useEffect(() => {
    setText('');
    input.current?.focus();
  }, [key]);

  if (selection.type === 'shape' && !shape) return null;

  // Anchor below the shape, or below the clicked point, and keep the popover inside the frame.
  const anchorX = shape ? shape.x + shape.width / 2 : (selection as { x: number }).x;
  const anchorY = shape ? shape.y + shape.height : (selection as { y: number }).y;
  const frameWidth = CANVAS_WIDTH * scale;
  const left = Math.min(Math.max(anchorX * scale - POPOVER_WIDTH / 2, 8), Math.max(8, frameWidth - POPOVER_WIDTH - 8));
  const below = anchorY * scale + 14;
  const flip = below > CANVAS_HEIGHT * scale - 190;
  const top = flip ? (shape ? shape.y : anchorY) * scale - 14 : below;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText('');
    onAsk(value);
  };

  return (
    <div
      data-testid="canvas-popover"
      className="absolute z-10 rounded-xl border border-slate-200 bg-white p-3 shadow-xl"
      style={{ left, top, width: POPOVER_WIDTH, transform: flip ? 'translateY(-100%)' : undefined }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between">
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
          {shape ? KIND_LABEL[shape.kind] : 'Empty canvas'}
        </p>
        <button onClick={onClose} aria-label="Close" className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {shape ? (
        <>
          <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Colour">
            {PALETTE.map((color) => (
              <button
                key={color}
                onClick={() => onColor(color)}
                aria-label={`Set colour ${color}`}
                data-testid="swatch"
                data-color={color}
                className={`h-6 w-6 rounded-full border border-black/10 transition hover:scale-110 ${
                  shape.color === color ? 'ring-2 ring-violet-500 ring-offset-1' : ''
                }`}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <div className="mb-3 flex gap-2">
            <input
              value={shape.text}
              onChange={(event) => onText(event.target.value.slice(0, 200))}
              placeholder="Label"
              aria-label="Shape label"
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
            />
            <button
              onClick={onDelete}
              data-testid="delete-shape"
              className="rounded-md border border-slate-300 px-2 py-1 text-sm text-slate-600 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
            >
              Delete
            </button>
          </div>
        </>
      ) : (
        <div className="mb-3 grid grid-cols-4 gap-1.5">
          {SHAPE_KINDS.map((kind) => (
            <button
              key={kind}
              onClick={() => onAddShape(kind, defaultColor)}
              data-testid={`add-${kind}`}
              className="rounded-md border border-slate-300 px-1 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-500 hover:bg-slate-50"
            >
              {KIND_LABEL[kind]}
            </button>
          ))}
        </div>
      )}

      <form onSubmit={submit} className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <SparkleIcon className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-violet-500" />
          <input
            ref={input}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => event.key === 'Escape' && onClose()}
            placeholder={shape ? 'Ask the agent to change this…' : 'Ask the agent to draw here…'}
            aria-label="Ask the agent"
            data-testid="popover-prompt"
            className="w-full rounded-lg border border-slate-300 py-2 pr-2 pl-8 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
          />
        </div>
        <button
          type="submit"
          disabled={!text.trim()}
          data-testid="popover-ask"
          className="rounded-lg bg-violet-600 px-3 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-40"
        >
          Ask
        </button>
      </form>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {SUGGESTIONS[shape ? 'shape' : 'point'].map((suggestion) => (
          <button
            key={suggestion}
            onClick={() => onAsk(suggestion)}
            className="rounded-full bg-violet-50 px-2.5 py-1 text-xs text-violet-700 hover:bg-violet-100"
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}
