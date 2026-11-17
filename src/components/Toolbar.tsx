/** The tool picker above the canvas: select, one tool per shape, and the AI tool. */
import type { ReactNode } from 'react';
import type { ShapeKind } from '../../shared/canvas';
import { SparkleIcon } from './AvatarStack';

export type Tool = 'select' | ShapeKind | 'ai';

interface ToolDefinition {
  tool: Tool;
  label: string;
  shortcut: string;
  icon: ReactNode;
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

export const TOOLS: ToolDefinition[] = [
  {
    tool: 'select',
    label: 'Select',
    shortcut: 'V',
    icon: <path d="M5 3.5l12.5 6.2-5.3 1.9-2 5.4L5 3.5z" {...stroke} />,
  },
  { tool: 'rectangle', label: 'Rectangle', shortcut: 'R', icon: <rect x="3.5" y="5" width="15" height="12" rx="2" {...stroke} /> },
  { tool: 'ellipse', label: 'Ellipse', shortcut: 'O', icon: <ellipse cx="11" cy="11" rx="7.5" ry="6.5" {...stroke} /> },
  { tool: 'triangle', label: 'Triangle', shortcut: 'T', icon: <path d="M11 4l7.5 13h-15L11 4z" {...stroke} /> },
  {
    tool: 'note',
    label: 'Sticky note',
    shortcut: 'N',
    icon: <path d="M4 4h14v9l-5 5H4V4zM18 13h-5v5" {...stroke} />,
  },
];

const SHORTCUTS = new Map<string, Tool>([...TOOLS.map(({ shortcut, tool }) => [shortcut.toLowerCase(), tool] as const), ['a', 'ai']]);

export function toolForKey(key: string): Tool | undefined {
  return SHORTCUTS.get(key.toLowerCase());
}

export function isShapeTool(tool: Tool): tool is ShapeKind {
  return tool !== 'select' && tool !== 'ai';
}

interface Props {
  tool: Tool;
  onChange(tool: Tool): void;
}

export function Toolbar({ tool, onChange }: Props) {
  return (
    <div
      role="toolbar"
      aria-label="Canvas tools"
      data-testid="toolbar"
      className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-md"
    >
      {TOOLS.map((definition) => (
        <ToolButton key={definition.tool} {...definition} active={tool === definition.tool} onClick={() => onChange(definition.tool)} />
      ))}
      <span className="mx-1 h-6 w-px bg-slate-200" aria-hidden="true" />
      <button
        type="button"
        onClick={() => onChange('ai')}
        aria-pressed={tool === 'ai'}
        aria-label="Ask AI (A)"
        title="Ask AI: click a shape or an empty spot — A"
        data-testid="tool-ai"
        className={`relative flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition ${
          tool === 'ai'
            ? 'bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-sm'
            : 'text-violet-700 hover:bg-violet-50'
        }`}
      >
        <SparkleIcon className="h-4 w-4" />
        Ask AI
        <kbd className={`ml-0.5 text-[10px] font-normal ${tool === 'ai' ? 'text-violet-100' : 'text-violet-400'}`}>A</kbd>
      </button>
    </div>
  );
}

function ToolButton({ tool, label, shortcut, icon, active, onClick }: ToolDefinition & { active: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={`${label} (${shortcut})`}
      title={`${label} — ${shortcut}`}
      data-testid={`tool-${tool}`}
      className={`relative grid h-9 w-9 place-items-center rounded-lg transition ${
        active ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
      }`}
    >
      <svg viewBox="0 0 22 22" className="h-5 w-5" aria-hidden="true">
        {icon}
      </svg>
      <kbd className={`absolute right-1 bottom-0.5 text-[9px] leading-none ${active ? 'text-slate-300' : 'text-slate-400'}`}>
        {shortcut}
      </kbd>
    </button>
  );
}
