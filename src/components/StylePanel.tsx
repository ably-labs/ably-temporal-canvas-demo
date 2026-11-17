/**
 * Properties of the selected shape, or of the shape about to be drawn. It sits over the top-left
 * of the canvas, so the toolbar stays about choosing a tool.
 */
import { PALETTE, type Shape } from '../../shared/canvas';

interface Props {
  /** The selected shape. Without one, the panel sets the colour for new shapes. */
  shape?: Shape;
  color: string;
  onColor(color: string): void;
  onText?(text: string): void;
  onBringToFront?(): void;
  onDelete?(): void;
}

export function StylePanel({ shape, color, onColor, onText, onBringToFront, onDelete }: Props) {
  return (
    <div
      data-testid="style-panel"
      className="absolute top-3 left-3 z-10 w-44 rounded-xl border border-slate-200 bg-white p-3 shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
        {shape ? 'Fill' : 'Fill for new shapes'}
      </p>
      <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Fill colour">
        {PALETTE.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => onColor(option)}
            aria-label={`Fill ${option}`}
            aria-pressed={color === option}
            data-testid="swatch"
            data-color={option}
            className={`h-6 w-6 rounded-full border border-black/10 transition hover:scale-110 ${
              color === option ? 'ring-2 ring-violet-500 ring-offset-1' : ''
            }`}
            style={{ backgroundColor: option }}
          />
        ))}
      </div>

      {shape && (
        <>
          <label className="mt-3 block">
            <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Label</span>
            <input
              value={shape.text}
              onChange={(event) => onText?.(event.target.value.slice(0, 200))}
              placeholder="Add text"
              data-testid="shape-label"
              className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
            />
          </label>
          <div className="mt-3 flex gap-1.5">
            <button
              type="button"
              onClick={onBringToFront}
              data-testid="bring-to-front"
              className="flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
            >
              To front
            </button>
            <button
              type="button"
              onClick={onDelete}
              data-testid="delete-shape"
              className="flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
            >
              Delete
            </button>
          </div>
        </>
      )}
    </div>
  );
}
