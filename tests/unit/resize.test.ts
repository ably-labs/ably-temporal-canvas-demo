import { describe, expect, it } from 'vitest';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../../shared/canvas';
import { cornerPoint, MIN_SHAPE_SIZE, resizeFromCorner } from '../../src/lib/resize';

const start = { x: 100, y: 100, width: 200, height: 100 };

describe('resizeFromCorner', () => {
  it('moves the dragged corner and keeps the opposite corner in place', () => {
    expect(resizeFromCorner(start, 'se', { x: 400, y: 300 })).toEqual({ x: 100, y: 100, width: 300, height: 200 });
    expect(resizeFromCorner(start, 'nw', { x: 50, y: 60 })).toEqual({ x: 50, y: 60, width: 250, height: 140 });
    expect(resizeFromCorner(start, 'ne', { x: 350, y: 80 })).toEqual({ x: 100, y: 80, width: 250, height: 120 });
    expect(resizeFromCorner(start, 'sw', { x: 150, y: 260 })).toEqual({ x: 150, y: 100, width: 150, height: 160 });
  });

  it('stops at the minimum size, so a corner cannot cross the opposite one', () => {
    expect(resizeFromCorner(start, 'se', { x: 0, y: 0 })).toEqual({ x: 100, y: 100, width: MIN_SHAPE_SIZE, height: MIN_SHAPE_SIZE });
    expect(resizeFromCorner(start, 'nw', { x: 900, y: 900 })).toEqual({
      x: 300 - MIN_SHAPE_SIZE,
      y: 200 - MIN_SHAPE_SIZE,
      width: MIN_SHAPE_SIZE,
      height: MIN_SHAPE_SIZE,
    });
  });

  it('keeps the shape inside the canvas when the pointer leaves it', () => {
    expect(resizeFromCorner(start, 'se', { x: 5000, y: 5000 })).toEqual({
      x: 100,
      y: 100,
      width: CANVAS_WIDTH - 100,
      height: CANVAS_HEIGHT - 100,
    });
    expect(resizeFromCorner(start, 'nw', { x: -50, y: -50 })).toEqual({ x: 0, y: 0, width: 300, height: 200 });
  });

  it('keeps the proportions when asked, following the axis dragged further', () => {
    expect(resizeFromCorner(start, 'se', { x: 500, y: 150 }, true)).toEqual({ x: 100, y: 100, width: 400, height: 200 });
    // Dragged up by twice the height: it would double, but only 1.5x fits before the left edge.
    expect(resizeFromCorner(start, 'nw', { x: 200, y: 0 }, true)).toEqual({ x: 0, y: 50, width: 300, height: 150 });
    const shrunk = resizeFromCorner(start, 'se', { x: 150, y: 110 }, true);
    expect(shrunk).toEqual({ x: 100, y: 100, width: 50, height: 25 });
  });

  it('keeps the proportions inside the canvas and above the minimum size', () => {
    const grown = resizeFromCorner(start, 'se', { x: 5000, y: 5000 }, true);
    expect(grown.width / grown.height).toBeCloseTo(2);
    expect(grown.x + grown.width).toBeLessThanOrEqual(CANVAS_WIDTH);
    expect(grown.y + grown.height).toBeLessThanOrEqual(CANVAS_HEIGHT);
    const tiny = resizeFromCorner(start, 'se', { x: 0, y: 0 }, true);
    expect(tiny).toEqual({ x: 100, y: 100, width: 20, height: MIN_SHAPE_SIZE });
  });
});

describe('cornerPoint', () => {
  it('places each handle on its corner', () => {
    expect(cornerPoint(start, 'nw')).toEqual({ x: 100, y: 100 });
    expect(cornerPoint(start, 'ne')).toEqual({ x: 300, y: 100 });
    expect(cornerPoint(start, 'sw')).toEqual({ x: 100, y: 200 });
    expect(cornerPoint(start, 'se')).toEqual({ x: 300, y: 200 });
  });
});
