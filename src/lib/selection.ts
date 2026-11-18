/** Selecting and moving several shapes at once. Pure, so it can be unit tested. */
import { CANVAS_HEIGHT, CANVAS_WIDTH, clamp, type Point, type Shape } from '../../shared/canvas';
import type { Bounds } from './resize';

/** The rectangle between two points. */
export function boundsBetween(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** The shapes a selection rectangle touches, back to front. */
export function shapesInBounds(shapes: Shape[], area: Bounds): Shape[] {
  return shapes.filter(
    (shape) =>
      shape.x < area.x + area.width &&
      shape.x + shape.width > area.x &&
      shape.y < area.y + area.height &&
      shape.y + shape.height > area.y,
  );
}

/** Adds the id to the selection, or takes it out if it is already there. */
export function toggleSelected(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id];
}

/**
 * How far a group of shapes can move by `delta` before one of them would leave the canvas.
 * The whole group stops together, so the shapes keep their places relative to each other.
 */
export function clampGroupDelta(shapes: Pick<Shape, 'x' | 'y' | 'width' | 'height'>[], delta: Point): Point {
  if (shapes.length === 0) return { x: 0, y: 0 };
  const left = Math.min(...shapes.map((shape) => shape.x));
  const top = Math.min(...shapes.map((shape) => shape.y));
  const right = Math.max(...shapes.map((shape) => shape.x + shape.width));
  const bottom = Math.max(...shapes.map((shape) => shape.y + shape.height));
  return {
    x: Math.round(clamp(delta.x, -left, Math.max(-left, CANVAS_WIDTH - right))),
    y: Math.round(clamp(delta.y, -top, Math.max(-top, CANVAS_HEIGHT - bottom))),
  };
}
