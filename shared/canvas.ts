/**
 * The canvas data model, as it is stored in LiveObjects on the canvas channel.
 *
 * The channel object (root map) holds:
 *   - `background`: a hex colour string.
 *   - `shape_<id>`: one LiveMap per shape, with one key per property, so two writers who change
 *     different properties of one shape (a user dragging it while the agent recolours it) both win.
 *
 * Shapes live directly on the root rather than under a nested `shapes` map, so nobody has to
 * create a container before the first write and two clients cannot race to create it.
 *
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

export const CANVAS_WIDTH = 1200;
export const CANVAS_HEIGHT = 800;
export const DEFAULT_BACKGROUND = '#f8fafc';
export const SHAPE_KEY_PREFIX = 'shape_';

/** The kinds that fill a box. */
export const BOX_KINDS = ['rectangle', 'ellipse', 'triangle', 'note', 'text'] as const;
export type BoxKind = (typeof BOX_KINDS)[number];
export const SHAPE_KINDS = [...BOX_KINDS, 'line'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export interface Shape {
  id: string;
  kind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  text: string;
  /** Stacking order: higher is in front. */
  z: number;
  /**
   * Lines only. A line runs between two opposite corners of its box: top-left to bottom-right, or
   * bottom-left to top-right when `flip` is true. Keeping a line as a box lets it be moved and
   * stored like every other shape.
   */
  flip?: boolean;
}

export interface Point {
  x: number;
  y: number;
}

export const LINE_THICKNESS = 4;

export const AGENT_KEY_PREFIX = 'agent_';
/** The size of an agent's sprite, in canvas units. An agent's x and y are its centre. */
export const AGENT_SIZE = 56;

export type AgentStatus = 'idle' | 'thinking' | 'working';

/**
 * An agent as an actor on the canvas, stored in LiveObjects under `agent_<id>` on the channel
 * object, beside the shapes. Its workflow moves it and sets its status as it works.
 */
export interface AgentActor {
  id: string;
  name: string;
  x: number;
  y: number;
  color: string;
  status: AgentStatus;
  /** What the agent is doing, in a few words, shown under its sprite. */
  statusText: string;
  /** The standing goal the agent keeps true as the canvas changes. Empty when it is not watching. */
  goal: string;
  /** The id of the model the agent uses. Empty for the default. */
  model: string;
  /** The agent's notes to itself about its own state, kept between turns. */
  notes: string;
}

/** The key on the channel object that holds the model chosen for the canvas's own agent. */
export const CANVAS_AGENT_MODEL_KEY = 'canvasAgentModel';

export interface CanvasSnapshot {
  background: string;
  shapes: Shape[];
}

export const PALETTE = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#64748b',
  '#0f172a',
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

export function isShapeKind(value: unknown): value is ShapeKind {
  return typeof value === 'string' && (SHAPE_KINDS as readonly string[]).includes(value);
}

export function shapeKey(id: string): string {
  return `${SHAPE_KEY_PREFIX}${id}`;
}

const SHAPE_ID = /^[a-z0-9]{1,24}$/i;
export function isShapeId(value: unknown): value is string {
  return typeof value === 'string' && SHAPE_ID.test(value);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const finite = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Builds a shape from whatever a map holds, tolerating missing or malformed properties. */
export function parseShape(id: string, raw: unknown): Shape | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  return {
    id,
    kind: isShapeKind(value.kind) ? value.kind : 'rectangle',
    x: finite(value.x, 0),
    y: finite(value.y, 0),
    width: Math.max(1, finite(value.width, 120)),
    height: Math.max(1, finite(value.height, 80)),
    color: isHexColor(value.color) ? value.color : '#64748b',
    text: typeof value.text === 'string' ? value.text : '',
    z: finite(value.z, 0),
    ...(value.kind === 'line' ? { flip: value.flip === true } : {}),
  };
}

export function isBoxKind(value: unknown): value is BoxKind {
  return typeof value === 'string' && (BOX_KINDS as readonly string[]).includes(value);
}

/** The two ends of a line, left end first. */
export function lineEndpoints(line: Pick<Shape, 'x' | 'y' | 'width' | 'height' | 'flip'>): [Point, Point] {
  const { x, y, width, height } = line;
  return line.flip
    ? [
        { x, y: y + height },
        { x: x + width, y },
      ]
    : [
        { x, y },
        { x: x + width, y: y + height },
      ];
}

/**
 * The box and direction of the line between two points. A box is at least 1 unit each way, so a
 * horizontal or vertical line is off by at most 1 unit over its length, which nobody can see.
 */
export function lineFromEndpoints(a: Point, b: Point): Pick<Shape, 'x' | 'y' | 'width' | 'height' | 'flip'> {
  const clampX = (value: number) => clamp(Math.round(value), 0, CANVAS_WIDTH);
  const clampY = (value: number) => clamp(Math.round(value), 0, CANVAS_HEIGHT);
  const [ax, ay, bx, by] = [clampX(a.x), clampY(a.y), clampX(b.x), clampY(b.y)];
  const width = Math.max(1, Math.abs(bx - ax));
  const height = Math.max(1, Math.abs(by - ay));
  return {
    x: Math.min(Math.min(ax, bx), CANVAS_WIDTH - width),
    y: Math.min(Math.min(ay, by), CANVAS_HEIGHT - height),
    width,
    height,
    flip: (bx - ax) * (by - ay) < 0,
  };
}

/** Moves `end` so the line from `start` lies on the nearest multiple of 45 degrees. */
export function snapLineAngle(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return end;
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
}

/**
 * Reads the compact form of the channel object, as returned by `useObject().value` in the browser
 * and by `channel.object.get()` over HTTP, into a canvas snapshot with shapes in stacking order.
 */
export function parseCanvas(root: unknown): CanvasSnapshot {
  const value = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
  const shapes: Shape[] = [];
  for (const [key, raw] of Object.entries(value)) {
    if (!key.startsWith(SHAPE_KEY_PREFIX)) continue;
    const shape = parseShape(key.slice(SHAPE_KEY_PREFIX.length), raw);
    if (shape) shapes.push(shape);
  }
  shapes.sort((a, b) => a.z - b.z || a.id.localeCompare(b.id));
  return {
    background: isHexColor(value.background) ? value.background : DEFAULT_BACKGROUND,
    shapes,
  };
}

export function agentKey(id: string): string {
  return `${AGENT_KEY_PREFIX}${id}`;
}

const AGENT_STATUSES: readonly AgentStatus[] = ['idle', 'thinking', 'working'];

/** The agents on the canvas, from the compact form of the channel object, in a stable order. */
export function parseAgents(root: unknown): AgentActor[] {
  const value = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
  const agents: AgentActor[] = [];
  for (const [key, raw] of Object.entries(value)) {
    if (!key.startsWith(AGENT_KEY_PREFIX) || !raw || typeof raw !== 'object') continue;
    const actor = raw as Record<string, unknown>;
    agents.push({
      id: key.slice(AGENT_KEY_PREFIX.length),
      name: typeof actor.name === 'string' && actor.name ? actor.name : 'Agent',
      x: clamp(finite(actor.x, CANVAS_WIDTH / 2), 0, CANVAS_WIDTH),
      y: clamp(finite(actor.y, CANVAS_HEIGHT / 2), 0, CANVAS_HEIGHT),
      color: isHexColor(actor.color) ? actor.color : '#8b5cf6',
      status: AGENT_STATUSES.includes(actor.status as AgentStatus) ? (actor.status as AgentStatus) : 'idle',
      statusText: typeof actor.statusText === 'string' ? actor.statusText : '',
      goal: typeof actor.goal === 'string' ? actor.goal : '',
      model: typeof actor.model === 'string' ? actor.model : '',
      notes: typeof actor.notes === 'string' ? actor.notes : '',
    });
  }
  return agents.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Where an agent stands to work on a shape: beside it, level with its middle, and inside the
 * canvas. It stands on the left when there is room, so it does not cover what it is working on.
 */
export function standBeside(shape: Pick<Shape, 'x' | 'y' | 'width' | 'height'>): Point {
  const half = AGENT_SIZE / 2;
  const gap = 10;
  const left = shape.x - half - gap;
  const right = shape.x + shape.width + half + gap;
  const x = left >= half ? left : right <= CANVAS_WIDTH - half ? right : left;
  return {
    x: Math.round(clamp(x, half, CANVAS_WIDTH - half)),
    // Leave room under the sprite for its name and status.
    y: Math.round(clamp(shape.y + shape.height / 2, half, CANVAS_HEIGHT - half - 46)),
  };
}

export function nextZ(shapes: Shape[]): number {
  return shapes.reduce((max, shape) => Math.max(max, shape.z), 0) + 1;
}

export function shapeCenter(shape: Pick<Shape, 'x' | 'y' | 'width' | 'height'>): { x: number; y: number } {
  return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
}

/** Whether black or white text reads better on the given hex colour. */
export function readableTextColor(hex: string): '#0f172a' | '#ffffff' {
  if (!isHexColor(hex)) return '#0f172a';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? '#0f172a' : '#ffffff';
}

/**
 * A text shape is one line of text with no background. Its colour is the text colour, and its
 * height sets the font size, so resizing the shape scales the text.
 */
export function textFontSize(height: number): number {
  return clamp(Math.round(height * 0.6), 8, 400);
}

/** Roughly how wide a line of text is at a font size. Used where the text cannot be measured. */
export function estimateTextWidth(text: string, fontSize: number): number {
  return Math.round(Math.max(1, text.length) * fontSize * 0.56 + fontSize * 0.5);
}

/** The kinds whose text a person edits in place, by double-clicking. */
export function hasEditableText(kind: ShapeKind): boolean {
  return kind === 'text' || kind === 'note';
}

export function describeShape(shape: Shape): string {
  const label = shape.text ? ` "${shape.text}"` : '';
  return `${shape.kind}${label}`;
}
