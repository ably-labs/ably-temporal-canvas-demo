/** The geometry of resizing a shape by one of its corners. Pure, so it can be unit tested. */
import { CANVAS_HEIGHT, CANVAS_WIDTH, clamp } from '../../shared/canvas';

export const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
export type Corner = (typeof CORNERS)[number];

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_SHAPE_SIZE = 10;

export function isCorner(value: unknown): value is Corner {
  return typeof value === 'string' && (CORNERS as readonly string[]).includes(value);
}

/** Where a corner's handle sits. */
export function cornerPoint(bounds: Bounds, corner: Corner): { x: number; y: number } {
  return {
    x: corner.includes('w') ? bounds.x : bounds.x + bounds.width,
    y: corner.includes('n') ? bounds.y : bounds.y + bounds.height,
  };
}

/**
 * The bounds after dragging `corner` to `point`. The opposite corner stays where it is, the shape
 * stays inside the canvas and never gets smaller than the minimum, so a corner cannot be dragged
 * past the opposite one. With `keepAspect`, the shape keeps its proportions.
 */
export function resizeFromCorner(start: Bounds, corner: Corner, point: { x: number; y: number }, keepAspect = false): Bounds {
  const west = corner.includes('w');
  const north = corner.includes('n');
  const anchorX = west ? start.x + start.width : start.x;
  const anchorY = north ? start.y + start.height : start.y;
  const pointX = clamp(point.x, 0, CANVAS_WIDTH);
  const pointY = clamp(point.y, 0, CANVAS_HEIGHT);
  const roomX = west ? anchorX : CANVAS_WIDTH - anchorX;
  const roomY = north ? anchorY : CANVAS_HEIGHT - anchorY;

  let width = Math.max(MIN_SHAPE_SIZE, west ? anchorX - pointX : pointX - anchorX);
  let height = Math.max(MIN_SHAPE_SIZE, north ? anchorY - pointY : pointY - anchorY);

  if (keepAspect && start.width > 0 && start.height > 0) {
    // Follow whichever axis the pointer has moved further along, then fit the result in the canvas.
    const grow = Math.max(width / start.width, height / start.height);
    const smallest = Math.max(MIN_SHAPE_SIZE / start.width, MIN_SHAPE_SIZE / start.height);
    const largest = Math.min(roomX / start.width, roomY / start.height);
    const factor = Math.min(Math.max(grow, smallest), Math.max(largest, smallest));
    width = start.width * factor;
    height = start.height * factor;
  }

  width = Math.round(Math.min(width, roomX));
  height = Math.round(Math.min(height, roomY));
  return {
    x: Math.round(west ? anchorX - width : anchorX),
    y: Math.round(north ? anchorY - height : anchorY),
    width,
    height,
  };
}
