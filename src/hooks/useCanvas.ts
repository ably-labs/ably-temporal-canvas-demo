/**
 * The canvas state, read from and written to LiveObjects on the canvas channel.
 * Every collaborator and the agent write to the same objects, and Ably merges the writes.
 */
import { useCallback, useMemo } from 'react';
import { LiveMap, type LiveMapPathObject, type Value } from '@ably/pubsub-device/liveobjects';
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
  removeShape(id: string): void;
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
}

const report = (action: string) => (error: unknown) => console.error(`[canvas] ${action} failed`, error);

/**
 * @param onEdit Called each time this person changes a shape or the background. The workspace
 *   uses it to tell the canvas's agents, which cannot see LiveObjects changes for themselves.
 */
export function useCanvas(onEdit?: () => void): CanvasApi {
  const { value, object, error } = useObject();
  const canvas = useMemo(() => parseCanvas(value), [value]);
  const agents = useMemo(() => parseAgents(value), [value]);

  const addShape = useCallback(
    (shape: Omit<Shape, 'id' | 'z'>) => {
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      const full: Shape = { ...shape, id, z: nextZ(parseCanvas(object?.compact()).shapes) };
      object?.set(shapeKey(id), LiveMap.create({ ...full })).catch(report('add shape'));
      onEdit?.();
      return id;
    },
    [object, onEdit],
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
      onEdit?.();
    },
    [object, onEdit],
  );

  const removeShape = useCallback(
    (id: string) => {
      object?.remove(shapeKey(id)).catch(report('remove shape'));
      onEdit?.();
    },
    [object, onEdit],
  );

  const setBackground = useCallback(
    (color: string) => {
      object?.set('background', color).catch(report('set background'));
      onEdit?.();
    },
    [object, onEdit],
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

  const stored = (value as Record<string, unknown> | undefined)?.[CANVAS_AGENT_MODEL_KEY];

  return {
    agents,
    setAgentModel,
    canvasAgentModel: typeof stored === 'string' ? stored : '',
    setCanvasAgentModel,
    addAgent,
    moveAgent,
    removeAgent,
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
