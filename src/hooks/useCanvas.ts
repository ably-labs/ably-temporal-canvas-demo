/**
 * The canvas state, read from and written to LiveObjects on the canvas channel.
 * Every collaborator and the agent write to the same objects, and Ably merges the writes.
 */
import { useCallback, useMemo } from 'react';
import { LiveMap, type LiveMapPathObject, type Value } from '@ably/pubsub-device/liveobjects';
import { useObject } from '@ably/pubsub-device/liveobjects/react';
import { type CanvasSnapshot, nextZ, parseCanvas, type Shape, type ShapeKind, shapeKey } from '../../shared/canvas';

export type ShapePatch = Partial<Omit<Shape, 'id'>>;

export interface CanvasApi {
  canvas: CanvasSnapshot;
  /** False until the channel object has synced. */
  ready: boolean;
  error: string | null;
  addShape(shape: Omit<Shape, 'id' | 'z'>): string;
  updateShape(id: string, patch: ShapePatch): void;
  removeShape(id: string): void;
  setBackground(color: string): void;
}

const report = (action: string) => (error: unknown) => console.error(`[canvas] ${action} failed`, error);

export function useCanvas(): CanvasApi {
  const { value, object, error } = useObject();
  const canvas = useMemo(() => parseCanvas(value), [value]);

  const addShape = useCallback(
    (shape: Omit<Shape, 'id' | 'z'>) => {
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      const full: Shape = { ...shape, id, z: nextZ(parseCanvas(object?.compact()).shapes) };
      object?.set(shapeKey(id), LiveMap.create({ ...full })).catch(report('add shape'));
      return id;
    },
    [object],
  );

  const updateShape = useCallback(
    (id: string, patch: ShapePatch) => {
      const shape = object?.get(shapeKey(id)) as LiveMapPathObject<Record<string, Value>> | undefined;
      if (!shape) return;
      // One batch, so a move's x and y arrive together.
      shape
        .batch((context) => {
          for (const [key, next] of Object.entries(patch)) {
            if (next !== undefined) context.set(key, next);
          }
        })
        .catch(report('update shape'));
    },
    [object],
  );

  const removeShape = useCallback(
    (id: string) => {
      object?.remove(shapeKey(id)).catch(report('remove shape'));
    },
    [object],
  );

  const setBackground = useCallback(
    (color: string) => {
      object?.set('background', color).catch(report('set background'));
    },
    [object],
  );

  return {
    canvas,
    ready: object !== undefined,
    error: error ? error.message : null,
    addShape,
    updateShape,
    removeShape,
    setBackground,
  };
}

export const DEFAULT_SHAPE_SIZE: Record<ShapeKind, { width: number; height: number }> = {
  rectangle: { width: 160, height: 100 },
  ellipse: { width: 130, height: 130 },
  triangle: { width: 140, height: 120 },
  note: { width: 170, height: 130 },
  text: { width: 220, height: 48 },
  line: { width: 160, height: 1 },
};
