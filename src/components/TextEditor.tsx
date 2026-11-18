/**
 * Edits the words of a text shape or a sticky note in place, over the shape on the canvas.
 * Each keystroke is written to the shared canvas, so collaborators see the text as it is typed.
 */
import { useEffect, useRef } from 'react';
import { readableTextColor, type Shape, textFontSize } from '../../shared/canvas';

interface Props {
  shape: Shape;
  scale: number;
  onChange(text: string): void;
  /** Called when editing ends: Enter or Escape, or the editor loses focus. */
  onDone(): void;
}

const MAX_TEXT = 200;

export function TextEditor({ shape, scale, onChange, onDone }: Props) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [shape.id]);

  const common = {
    ref: field,
    value: shape.text,
    maxLength: MAX_TEXT,
    'aria-label': shape.kind === 'text' ? 'Text' : 'Note text',
    'data-testid': 'text-editor',
    onBlur: onDone,
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  };

  if (shape.kind === 'text') {
    const fontSize = textFontSize(shape.height) * scale;
    return (
      <input
        {...common}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => (event.key === 'Enter' || event.key === 'Escape') && onDone()}
        placeholder="Type…"
        className="absolute z-20 border-0 bg-transparent p-0 font-medium outline-none placeholder:text-slate-400"
        style={{
          left: shape.x * scale + fontSize * 0.25,
          top: shape.y * scale,
          height: shape.height * scale,
          // Wide enough for what is typed next, whatever the shape's stored width is.
          width: Math.max(shape.width * scale, (shape.text.length + 6) * fontSize * 0.62),
          fontSize,
          lineHeight: `${shape.height * scale}px`,
          color: shape.color,
        }}
      />
    );
  }

  return (
    <textarea
      {...common}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
          event.preventDefault();
          onDone();
        }
      }}
      placeholder="Note"
      className="absolute z-20 resize-none border-0 bg-transparent p-2 text-center font-medium outline-none placeholder:opacity-50"
      style={{
        left: shape.x * scale,
        top: shape.y * scale,
        width: shape.width * scale,
        height: shape.height * scale,
        fontSize: 15 * scale,
        lineHeight: 1.25,
        color: readableTextColor(shape.color),
      }}
    />
  );
}
