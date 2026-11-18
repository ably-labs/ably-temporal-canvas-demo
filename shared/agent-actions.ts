/**
 * Turns one of the agent's tool calls into LiveObjects operations.
 *
 * Planning is pure: it reads a canvas snapshot and returns the operations to publish, so the
 * workflow can run it deterministically and then publish through the Ably Temporal plugin, and a
 * unit test can check it with no Ably connection.
 *
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  type CanvasSnapshot,
  type Point,
  type Shape,
  clamp,
  describeShape,
  isBoxKind,
  isHexColor,
  isShapeId,
  lineFromEndpoints,
  nextZ,
  shapeCenter,
  shapeKey,
} from './canvas.js';

export const TOOL_NAMES = ['create_shape', 'create_line', 'update_shape', 'delete_shape', 'set_background'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface AgentToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

/** A primitive LiveObjects value, in the typed form the REST API takes. */
export type ObjectValue = { string: string } | { number: number } | { boolean: boolean };

/** `mapSet` on the map at `path`, or on the channel object when `path` is omitted. */
export interface MapSetOp {
  path?: string;
  mapSet: { key: string; value: ObjectValue };
}

/** `mapRemove` on the channel object. */
export interface MapRemoveOp {
  mapRemove: { key: string };
}

export type PlannedOp = MapSetOp | MapRemoveOp;

export type ActionPlan =
  /** Create a shape map and attach it to the channel object under `key`. */
  | { type: 'create'; key: string; shape: Shape; summary: string; point: Point }
  /** Publish these operations as one atomic batch. */
  | { type: 'ops'; ops: PlannedOp[]; summary: string; point?: Point }
  /** The call cannot be applied. The message goes back to the model as the tool result. */
  | { type: 'error'; message: string };

export interface PlanContext {
  /** Returns a new shape id. The workflow passes a deterministic generator. */
  newShapeId: () => string;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const MIN_SIZE = 10;
const KIND_ERROR = 'kind must be rectangle, ellipse, triangle, note or text. Draw a line with create_line.';
const MAX_TEXT = 200;

function findShape(canvas: CanvasSnapshot, id: unknown): Shape | undefined {
  return isShapeId(id) ? canvas.shapes.find((shape) => shape.id === id) : undefined;
}

function unknownShape(id: unknown, canvas: CanvasSnapshot): ActionPlan {
  const known = canvas.shapes.map((shape) => shape.id).join(', ') || 'none';
  return { type: 'error', message: `No shape with id "${String(id)}". Shape ids on the canvas: ${known}.` };
}

/** The `entries` of a `mapCreate` for a shape. */
export function shapeEntries(shape: Shape): Record<string, { data: ObjectValue }> {
  return {
    id: { data: { string: shape.id } },
    kind: { data: { string: shape.kind } },
    x: { data: { number: shape.x } },
    y: { data: { number: shape.y } },
    width: { data: { number: shape.width } },
    height: { data: { number: shape.height } },
    color: { data: { string: shape.color } },
    text: { data: { string: shape.text } },
    z: { data: { number: shape.z } },
    ...(shape.kind === 'line' ? { flip: { data: { boolean: shape.flip === true } } } : {}),
  };
}

function planCreate(input: Record<string, unknown>, canvas: CanvasSnapshot, context: PlanContext): ActionPlan {
  if (!isBoxKind(input.kind)) return { type: 'error', message: KIND_ERROR };
  if (!isHexColor(input.color)) return { type: 'error', message: 'color must be a hex colour such as #3b82f6.' };
  if (input.kind === 'text' && (typeof input.text !== 'string' || !input.text.trim())) {
    return { type: 'error', message: 'A text shape needs its text.' };
  }
  const width = clamp(isFiniteNumber(input.width) ? input.width : 140, MIN_SIZE, CANVAS_WIDTH);
  const height = clamp(isFiniteNumber(input.height) ? input.height : 100, MIN_SIZE, CANVAS_HEIGHT);
  const id = context.newShapeId();
  const shape: Shape = {
    id,
    kind: input.kind,
    x: Math.round(clamp(isFiniteNumber(input.x) ? input.x : 0, 0, CANVAS_WIDTH - width)),
    y: Math.round(clamp(isFiniteNumber(input.y) ? input.y : 0, 0, CANVAS_HEIGHT - height)),
    width: Math.round(width),
    height: Math.round(height),
    color: input.color.toLowerCase(),
    text: typeof input.text === 'string' ? input.text.slice(0, MAX_TEXT) : '',
    z: nextZ(canvas.shapes),
  };
  return {
    type: 'create',
    key: shapeKey(id),
    shape,
    summary: `Created ${describeShape(shape)}`,
    point: shapeCenter(shape),
  };
}

function planLine(input: Record<string, unknown>, canvas: CanvasSnapshot, context: PlanContext): ActionPlan {
  if (!isHexColor(input.color)) return { type: 'error', message: 'color must be a hex colour such as #3b82f6.' };
  for (const key of ['x1', 'y1', 'x2', 'y2'] as const) {
    if (!isFiniteNumber(input[key])) return { type: 'error', message: `${key} must be a number.` };
  }
  const from = { x: input.x1 as number, y: input.y1 as number };
  const to = { x: input.x2 as number, y: input.y2 as number };
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return { type: 'error', message: 'A line needs two different end points.' };
  const id = context.newShapeId();
  const shape: Shape = {
    id,
    kind: 'line',
    ...lineFromEndpoints(from, to),
    color: input.color.toLowerCase(),
    text: '',
    z: nextZ(canvas.shapes),
  };
  return { type: 'create', key: shapeKey(id), shape, summary: 'Created line', point: shapeCenter(shape) };
}

function planUpdate(input: Record<string, unknown>, canvas: CanvasSnapshot): ActionPlan {
  const shape = findShape(canvas, input.id);
  if (!shape) return unknownShape(input.id, canvas);

  const next: Shape = { ...shape };
  const changed: string[] = [];
  const set = <K extends keyof Shape>(key: K, value: Shape[K], label: string) => {
    if (next[key] === value) return;
    next[key] = value;
    changed.push(label);
  };

  if (input.color !== undefined) {
    if (!isHexColor(input.color)) return { type: 'error', message: 'color must be a hex colour such as #3b82f6.' };
    set('color', input.color.toLowerCase(), `colour to ${input.color.toLowerCase()}`);
  }
  if (input.kind !== undefined) {
    if (shape.kind === 'line') return { type: 'error', message: 'A line cannot become another kind of shape.' };
    if (!isBoxKind(input.kind)) return { type: 'error', message: KIND_ERROR };
    set('kind', input.kind, `kind to ${input.kind}`);
  }
  if (input.text !== undefined) {
    if (typeof input.text !== 'string') return { type: 'error', message: 'text must be a string.' };
    set('text', input.text.slice(0, MAX_TEXT), 'text');
  }
  for (const key of ['width', 'height'] as const) {
    if (input[key] === undefined) continue;
    if (!isFiniteNumber(input[key])) return { type: 'error', message: `${key} must be a number.` };
    const limit = key === 'width' ? CANVAS_WIDTH : CANVAS_HEIGHT;
    set(key, Math.round(clamp(input[key], MIN_SIZE, limit)), key);
  }
  for (const key of ['x', 'y'] as const) {
    if (input[key] === undefined) continue;
    if (!isFiniteNumber(input[key])) return { type: 'error', message: `${key} must be a number.` };
    const limit = key === 'x' ? CANVAS_WIDTH - next.width : CANVAS_HEIGHT - next.height;
    set(key, Math.round(clamp(input[key], 0, Math.max(0, limit))), 'position');
  }
  if (input.bringToFront === true) {
    const top = nextZ(canvas.shapes.filter((other) => other.id !== shape.id));
    set('z', top, 'stacking order');
  }

  if (changed.length === 0) {
    return { type: 'error', message: `Nothing to change: shape ${shape.id} already has those values.` };
  }

  const path = shapeKey(shape.id);
  const ops: PlannedOp[] = [];
  for (const key of Object.keys(next) as (keyof Shape)[]) {
    if (next[key] === shape[key]) continue;
    const raw = next[key];
    if (raw === undefined) continue;
    const value: ObjectValue =
      typeof raw === 'number' ? { number: raw } : typeof raw === 'boolean' ? { boolean: raw } : { string: raw };
    ops.push({ path, mapSet: { key, value } });
  }
  return {
    type: 'ops',
    ops,
    summary: `Changed ${[...new Set(changed)].join(', ')} of ${describeShape(next)}`,
    point: shapeCenter(next),
  };
}

function planDelete(input: Record<string, unknown>, canvas: CanvasSnapshot): ActionPlan {
  const shape = findShape(canvas, input.id);
  if (!shape) return unknownShape(input.id, canvas);
  return {
    type: 'ops',
    ops: [{ mapRemove: { key: shapeKey(shape.id) } }],
    summary: `Deleted ${describeShape(shape)}`,
    point: shapeCenter(shape),
  };
}

function planBackground(input: Record<string, unknown>): ActionPlan {
  if (!isHexColor(input.color)) return { type: 'error', message: 'color must be a hex colour such as #f8fafc.' };
  const color = input.color.toLowerCase();
  return {
    type: 'ops',
    ops: [{ mapSet: { key: 'background', value: { string: color } } }],
    summary: `Set the canvas background to ${color}`,
  };
}

export function planToolCall(call: AgentToolCall, canvas: CanvasSnapshot, context: PlanContext): ActionPlan {
  const input = asRecord(call.input);
  switch (call.toolName as ToolName) {
    case 'create_shape':
      return planCreate(input, canvas, context);
    case 'create_line':
      return planLine(input, canvas, context);
    case 'update_shape':
      return planUpdate(input, canvas);
    case 'delete_shape':
      return planDelete(input, canvas);
    case 'set_background':
      return planBackground(input);
    default:
      return { type: 'error', message: `Unknown tool "${call.toolName}".` };
  }
}

/** What an agent is doing while it carries out a plan, in a few words, for the status under its sprite. */
export function describeActivity(call: AgentToolCall, plan: ActionPlan, canvas: CanvasSnapshot): string {
  if (plan.type === 'error') return 'Rethinking';
  const input = asRecord(call.input);
  const target = findShape(canvas, input.id);
  switch (call.toolName as ToolName) {
    case 'create_shape':
      return plan.type === 'create' && plan.shape.kind === 'text' ? 'Writing text' : `Drawing ${withArticle(String(input.kind))}`;
    case 'create_line':
      return 'Drawing a line';
    case 'update_shape': {
      const what = target ? `the ${target.kind}` : 'a shape';
      const keys = Object.keys(input).filter((key) => key !== 'id');
      if (keys.every((key) => key === 'color')) return `Recolouring ${what}`;
      if (keys.every((key) => key === 'x' || key === 'y')) return `Moving ${what}`;
      if (keys.every((key) => key === 'width' || key === 'height' || key === 'x' || key === 'y')) return `Resizing ${what}`;
      return `Changing ${what}`;
    }
    case 'delete_shape':
      return target ? `Deleting the ${target.kind}` : 'Deleting a shape';
    case 'set_background':
      return 'Painting the background';
    default:
      return 'Working';
  }
}

const withArticle = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;

/** The shape a plan is about, as it is before the plan is applied. An agent walks to it first. */
export function targetShape(plan: ActionPlan, before: CanvasSnapshot): Shape | undefined {
  if (plan.type === 'create') return plan.shape;
  if (plan.type !== 'ops') return undefined;
  for (const op of plan.ops) {
    const key = 'mapRemove' in op ? op.mapRemove.key : op.path;
    const shape = key === undefined ? undefined : before.shapes.find((candidate) => shapeKey(candidate.id) === key);
    if (shape) return shape;
  }
  return undefined;
}

/** The shape a successful plan created or changed, as it is in the snapshot after the plan. */
export function affectedShape(plan: ActionPlan, after: CanvasSnapshot): Shape | undefined {
  if (plan.type === 'create') return plan.shape;
  if (plan.type !== 'ops') return undefined;
  const path = plan.ops.find((op): op is MapSetOp & { path: string } => 'mapSet' in op && op.path !== undefined)?.path;
  return path === undefined ? undefined : after.shapes.find((shape) => shapeKey(shape.id) === path);
}

/**
 * Applies a plan to a snapshot. The workflow uses it to keep its view of the canvas current
 * between the tool calls of one model step, without another read from Ably.
 */
export function applyPlan(canvas: CanvasSnapshot, plan: ActionPlan): CanvasSnapshot {
  if (plan.type === 'error') return canvas;
  if (plan.type === 'create') return { ...canvas, shapes: [...canvas.shapes, plan.shape] };

  let { background } = canvas;
  let shapes = canvas.shapes;
  for (const op of plan.ops) {
    if ('mapRemove' in op) {
      shapes = shapes.filter((shape) => shapeKey(shape.id) !== op.mapRemove.key);
    } else if (op.path === undefined) {
      if (op.mapSet.key === 'background' && 'string' in op.mapSet.value) background = op.mapSet.value.string;
    } else {
      const value = Object.values(op.mapSet.value)[0];
      shapes = shapes.map((shape) => (shapeKey(shape.id) === op.path ? { ...shape, [op.mapSet.key]: value } : shape));
    }
  }
  return { background, shapes };
}
