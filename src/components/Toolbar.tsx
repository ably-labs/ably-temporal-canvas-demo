/** The toolbar above the canvas: the tools, the fill colour, delete, and the AI tool. */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { PALETTE, type ShapeKind } from '../../shared/canvas';
import { SparkleIcon } from './AvatarStack';

export type Tool = 'select' | ShapeKind | 'ai';
/** The tools that draw a shape with a click or a drag. The text tool places text with a click. */
export type DrawnKind = Exclude<ShapeKind, 'text'>;

interface ToolDefinition {
  tool: Tool;
  label: string;
  shortcut: string;
  icon: ReactNode;
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

export const TOOLS: ToolDefinition[] = [
  { tool: 'select', label: 'Select', shortcut: 'V', icon: <path d="M5 3.5l12.5 6.2-5.3 1.9-2 5.4L5 3.5z" {...stroke} /> },
  { tool: 'rectangle', label: 'Rectangle', shortcut: 'R', icon: <rect x="3.5" y="5" width="15" height="12" rx="2" {...stroke} /> },
  { tool: 'ellipse', label: 'Ellipse', shortcut: 'O', icon: <ellipse cx="11" cy="11" rx="7.5" ry="6.5" {...stroke} /> },
  { tool: 'triangle', label: 'Triangle', shortcut: 'G', icon: <path d="M11 4l7.5 13h-15L11 4z" {...stroke} /> },
  { tool: 'line', label: 'Line', shortcut: 'L', icon: <path d="M4.5 17.5l13-13" {...stroke} /> },
  { tool: 'note', label: 'Sticky note', shortcut: 'N', icon: <path d="M4 4h14v9l-5 5H4V4zM18 13h-5v5" {...stroke} /> },
  { tool: 'text', label: 'Text', shortcut: 'T', icon: <path d="M5 6V4.5h12V6M11 4.5v13M8.5 17.5h5" {...stroke} /> },
];

const SHORTCUTS = new Map<string, Tool>([...TOOLS.map(({ shortcut, tool }) => [shortcut.toLowerCase(), tool] as const), ['a', 'ai']]);

export function toolForKey(key: string): Tool | undefined {
  return SHORTCUTS.get(key.toLowerCase());
}

export function isDrawTool(tool: Tool): tool is DrawnKind {
  return tool !== 'select' && tool !== 'ai' && tool !== 'text';
}

interface Props {
  tool: Tool;
  onChange(tool: Tool): void;
  /** The selected shape's colour, or the colour the next shape or text will have. */
  color: string;
  onColor(color: string): void;
  /** Whether a shape is selected, so there is something to delete. */
  canDelete: boolean;
  onDelete(): void;
}

export function Toolbar({ tool, onChange, color, onColor, canDelete, onDelete }: Props) {
  return (
    <div
      role="toolbar"
      aria-label="Canvas tools"
      data-testid="toolbar"
      className="flex max-w-full flex-wrap items-center justify-center rounded-xl border border-slate-200 bg-white p-1 shadow-md sm:gap-1"
    >
      {TOOLS.map((definition) => (
        <ToolButton key={definition.tool} {...definition} active={tool === definition.tool} onClick={() => onChange(definition.tool)} />
      ))}
      <Divider />
      <ColorPicker color={color} onColor={onColor} />
      <button
        type="button"
        onClick={onDelete}
        disabled={!canDelete}
        aria-label="Delete the selected shape (Delete)"
        title="Delete the selected shape — Delete"
        data-testid="delete-shape"
        className="grid h-9 w-8 place-items-center rounded-lg text-slate-600 transition hover:bg-red-50 sm:w-9 hover:text-red-700 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-600"
      >
        <svg viewBox="0 0 22 22" className="h-5 w-5" aria-hidden="true">
          <path d="M4.5 6.5h13M9 6.5V4.5h4v2M6.5 6.5l.7 11h7.6l.7-11M9.3 9.5v5M12.7 9.5v5" {...stroke} />
        </svg>
      </button>
      <Divider />
      <button
        type="button"
        onClick={() => onChange('ai')}
        aria-pressed={tool === 'ai'}
        aria-label="Ask AI (A)"
        title="Ask AI: click a shape or an empty spot — A"
        data-testid="tool-ai"
        className={`relative flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition sm:px-3 ${
          tool === 'ai'
            ? 'bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-sm'
            : 'text-violet-700 hover:bg-violet-50'
        }`}
      >
        <SparkleIcon className="h-4 w-4" />
        {/* A narrow toolbar keeps the icon alone. The button's label still names it. */}
        <span className="hidden sm:inline">Ask AI</span>
        <kbd className={`ml-0.5 hidden text-[10px] font-normal sm:inline ${tool === 'ai' ? 'text-violet-100' : 'text-violet-400'}`}>A</kbd>
      </button>
    </div>
  );
}

const Divider = () => <span className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" aria-hidden="true" />;

function ToolButton({ tool, label, shortcut, icon, active, onClick }: ToolDefinition & { active: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={`${label} (${shortcut})`}
      title={`${label} — ${shortcut}`}
      data-testid={`tool-${tool}`}
      className={`relative grid h-9 w-8 place-items-center rounded-lg transition sm:w-9 ${
        active ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
      }`}
    >
      <svg viewBox="0 0 22 22" className="h-5 w-5" aria-hidden="true">
        {icon}
      </svg>
      {/* Shortcut hints are for keyboards, so a narrow toolbar leaves them out. */}
      <kbd className={`absolute right-1 bottom-0.5 hidden text-[9px] leading-none sm:block ${active ? 'text-slate-300' : 'text-slate-400'}`}>
        {shortcut}
      </kbd>
    </button>
  );
}

/** The colour of the selected shape, and of the next shape or text. Opens a palette below the toolbar. */
function ColorPicker({ color, onColor }: { color: string; onColor(color: string): void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="Colour"
        aria-haspopup="true"
        aria-expanded={open}
        title="Colour"
        data-testid="color-button"
        data-color={color}
        className={`grid h-9 w-8 place-items-center rounded-lg transition hover:bg-slate-100 sm:w-9 ${open ? 'bg-slate-100' : ''}`}
      >
        <span className="h-5 w-5 rounded-full border border-black/15 shadow-inner" style={{ backgroundColor: color }} />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Colour"
          data-testid="color-palette"
          className="absolute top-full left-1/2 z-30 mt-2 grid w-max -translate-x-1/2 grid-cols-5 gap-1.5 rounded-xl border border-slate-200 bg-white p-2 shadow-lg"
        >
          {PALETTE.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => {
                onColor(option);
                setOpen(false);
              }}
              aria-label={`Colour ${option}`}
              aria-pressed={color === option}
              data-testid="swatch"
              data-color={option}
              className={`h-8 w-8 rounded-full border border-black/10 transition hover:scale-110 sm:h-6 sm:w-6 ${
                color === option ? 'ring-2 ring-violet-500 ring-offset-1' : ''
              }`}
              style={{ backgroundColor: option }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
