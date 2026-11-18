import { describe, expect, it } from 'vitest';
import { CANVAS_HEIGHT, CANVAS_WIDTH, type Shape } from '../../shared/canvas';
import { boundsBetween, clampGroupDelta, shapesInBounds, toggleSelected } from '../../src/lib/selection';

const shape = (id: string, x: number, y: number, width = 100, height = 100): Shape => ({
  id,
  kind: 'rectangle',
  x,
  y,
  width,
  height,
  color: '#3b82f6',
  text: '',
  z: 1,
});

describe('selecting with a rectangle', () => {
  const shapes = [shape('a', 0, 0), shape('b', 300, 300), shape('c', 600, 0)];

  it('makes the same rectangle whichever way it is dragged', () => {
    expect(boundsBetween({ x: 300, y: 50 }, { x: 100, y: 200 })).toEqual({ x: 100, y: 50, width: 200, height: 150 });
  });

  it('selects every shape the rectangle touches', () => {
    expect(shapesInBounds(shapes, { x: 50, y: 50, width: 300, height: 300 }).map((s) => s.id)).toEqual(['a', 'b']);
    expect(shapesInBounds(shapes, { x: 0, y: 0, width: 1200, height: 800 }).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });

  it('selects nothing in empty space, or where it only meets an edge', () => {
    expect(shapesInBounds(shapes, { x: 150, y: 150, width: 100, height: 100 })).toEqual([]);
    expect(shapesInBounds(shapes, { x: 100, y: 0, width: 50, height: 50 })).toEqual([]);
  });
});

describe('toggleSelected', () => {
  it('adds a shape that is not selected, and takes out one that is', () => {
    expect(toggleSelected(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleSelected(['a', 'b'], 'a')).toEqual(['b']);
  });
});

describe('moving a group', () => {
  const group = [shape('a', 100, 100), shape('b', 400, 300, 200, 100)];

  it('moves freely while every shape stays inside the canvas', () => {
    expect(clampGroupDelta(group, { x: 50.4, y: -20.6 })).toEqual({ x: 50, y: -21 });
  });

  it('stops the whole group when one shape reaches an edge', () => {
    expect(clampGroupDelta(group, { x: -500, y: -500 })).toEqual({ x: -100, y: -100 });
    expect(clampGroupDelta(group, { x: 5000, y: 5000 })).toEqual({ x: CANVAS_WIDTH - 600, y: CANVAS_HEIGHT - 400 });
  });

  it('does not move an empty group', () => {
    expect(clampGroupDelta([], { x: 10, y: 10 })).toEqual({ x: 0, y: 0 });
  });
});
