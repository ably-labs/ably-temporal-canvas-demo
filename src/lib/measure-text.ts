import { estimateTextWidth } from '../../shared/canvas';

export const TEXT_FONT_FAMILY = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const TEXT_FONT_WEIGHT = 500;

let context: CanvasRenderingContext2D | null | undefined;

/** The width a text shape needs for its words at a font size, in canvas units. */
export function measureTextWidth(text: string, fontSize: number): number {
  context ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!context) return estimateTextWidth(text, fontSize);
  context.font = `${TEXT_FONT_WEIGHT} ${fontSize}px ${TEXT_FONT_FAMILY}`;
  // Half a character of padding either side of the words.
  return Math.round(context.measureText(text || ' ').width + fontSize * 0.5);
}
