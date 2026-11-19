/**
 * The canvas state, read from and written to LiveObjects on the canvas channel.
 * Every collaborator and the agent write to the same objects, and Ably merges the writes.
 */
import { useCallback, useMemo, useRef } from 'react';
import { DEVICE_KEY_PREFIX, deviceKey } from '../../shared/people';
import { LiveMap, type LiveMapBatchContext, type LiveMapPathObject, type Value } from '@ably/pubsub-device/liveobjects';
import { useObject } from '@ably/pubsub-device/liveobjects/react';
import {
  type AgentActor,
  agentKey,
  CANVAS_AGENT_MODEL_KEY,
  type CanvasSnapshot,
  nextZ,
  parseAgents,
  parseCanvas,
  type Shape,
  type ShapeKind,
  shapeKey,
} from '../../shared/canvas';

export type ShapePatch = Partial<Omit<Shape, 'id'>>;

export interface CanvasApi {
  canvas: CanvasSnapshot;
  /** False until the channel object has synced. */
  ready: boolean;
  error: string | null;
  addShape(shape: Omit<Shape, 'id' | 'z'>): string;
  updateShape(id: string, patch: ShapePatch): void;
  /**
   * Changes several shapes at once, keyed by shape id. The changes go out as one LiveObjects batch,
   * which is one channel message, so everyone sees the shapes change together.
   */
  updateShapes(patches: Record<string, ShapePatch>): void;
  removeShape(id: string): void;
  /** Removes several shapes at once, as one LiveObjects batch. */
  removeShapes(ids: string[]): void;
  setBackground(color: string): void;
  /** The agents on the canvas. Each is an object in LiveObjects, beside the shapes. */
  agents: AgentActor[];
  /** Puts an agent's sprite on the canvas. Its workflow moves it and sets its status from then on. */
  addAgent(agent: AgentActor): void;
  moveAgent(id: string, position: { x: number; y: number }): void;
  removeAgent(id: string): void;
  /** Records the model chosen for an agent on its sprite, so everyone sees the choice. */
  setAgentModel(id: string, model: string): void;
  /** The model chosen for the canvas's own agent. Empty for the default. */
  canvasAgentModel: string;
  setCanvasAgentModel(model: string): void;
  /**
   * Keeps on the canvas the device a person is notified on. With no device, takes it off, along
   * with every other key that holds `previous`, the device this browser had until now.
   */
  setDevice(clientId: string, deviceId: string | undefined, previous?: string): void;
}

const report = (action: string) => (error: unknown) => console.error(`[canvas] ${action} failed`, error);

export function useCanvas(): CanvasApi {
  const { value, object, error } = useObject();
  const canvas = useMemo(() => parseCanvas(value), [value]);
  const agents = useMemo(() => parseAgents(value), [value]);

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

  const updateShapes = useCallback(
    (patches: Record<string, ShapePatch>) => {
      if (!object || Object.keys(patches).length === 0) return;
      // One batch on the root for every shape: a batch on each shape would be a message per shape,
      // and the shapes of a group being moved would arrive, and be drawn, one after another.
      object
        .batch((root) => {
          for (const [id, patch] of Object.entries(patches)) {
            const shape = root.get(shapeKey(id)) as LiveMapBatchContext<Record<string, Value>> | undefined;
            // A shape that someone has deleted meanwhile is left out.
            if (!shape) continue;
            for (const [key, next] of Object.entries(patch)) {
              if (next !== undefined) shape.set(key, next);
            }
          }
        })
        .catch(report('update shapes'));
    },
    [object],
  );

  const removeShape = useCallback(
    (id: string) => {
      object?.remove(shapeKey(id)).catch(report('remove shape'));
    },
    [object],
  );

  const removeShapes = useCallback(
    (ids: string[]) => {
      if (!object || ids.length === 0) return;
      object
        .batch((root) => {
          for (const id of ids) root.remove(shapeKey(id));
        })
        .catch(report('remove shapes'));
    },
    [object],
  );

  const setBackground = useCallback(
    (color: string) => {
      object?.set('background', color).catch(report('set background'));
    },
    [object],
  );

  const addAgent = useCallback(
    (agent: AgentActor) => {
      const { id, ...fields } = agent;
      object?.set(agentKey(id), LiveMap.create({ ...fields })).catch(report('add agent'));
    },
    [object],
  );

  const moveAgent = useCallback(
    (id: string, position: { x: number; y: number }) => {
      const agent = object?.get(agentKey(id)) as LiveMapPathObject<Record<string, Value>> | undefined;
      agent
        ?.batch((context) => {
          context.set('x', Math.round(position.x));
          context.set('y', Math.round(position.y));
        })
        .catch(report('move agent'));
    },
    [object],
  );

  const removeAgent = useCallback(
    (id: string) => {
      object?.remove(agentKey(id)).catch(report('remove agent'));
    },
    [object],
  );

  const setAgentModel = useCallback(
    (id: string, model: string) => {
      const agent = object?.get(agentKey(id)) as LiveMapPathObject<Record<string, Value>> | undefined;
      agent?.set('model', model).catch(report('set agent model'));
    },
    [object],
  );

  const setCanvasAgentModel = useCallback(
    (model: string) => {
      object?.set(CANVAS_AGENT_MODEL_KEY, model).catch(report('set canvas agent model'));
    },
    [object],
  );

  const latestValue = useRef(value);
  latestValue.current = value;
  const setDevice = useCallback(
    (clientId: string, deviceId: string | undefined, previous?: string) => {
      if (!object) return;
      const root = (latestValue.current ?? {}) as Record<string, unknown>;
      if (deviceId) {
        if (root[deviceKey(clientId)] !== deviceId) object.set(deviceKey(clientId), deviceId).catch(report('turn notifications on'));
        return;
      }
      // Off: this person's key goes, and so does every key that holds the device this browser had.
      const keys = Object.keys(root).filter((key) => key === deviceKey(clientId) || (previous !== undefined && key.startsWith(DEVICE_KEY_PREFIX) && root[key] === previous));
      if (keys.length === 0) return;
      object
        .batch((context) => {
          for (const key of keys) context.remove(key);
        })
        .catch(report('turn notifications off'));
    },
    [object],
  );

  const stored = (value as Record<string, unknown> | undefined)?.[CANVAS_AGENT_MODEL_KEY];

  return {
    agents,
    setAgentModel,
    canvasAgentModel: typeof stored === 'string' ? stored : '',
    setCanvasAgentModel,
    setDevice,
    addAgent,
    moveAgent,
    removeAgent,
    canvas,
    ready: object !== undefined,
    error: error ? error.message : null,
    addShape,
    updateShape,
    updateShapes,
    removeShape,
    removeShapes,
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
