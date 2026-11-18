/**
 * Naming shared by the browser, the API functions, the worker and the workflow.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

export const TASK_QUEUE = 'canvas-agent';
export const CANVAS_WORKFLOW_TYPE = 'canvasWorkflow';
export const AGENT_WORKFLOW_TYPE = 'agentWorkflow';
export const DEFAULT_CHANNEL_TEMPLATE = 'ai:{workflowId}';
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-4.5';

/** The canvas's own agent. It has no sprite: people talk to it in the panel beside the canvas. */
export const CANVAS_AGENT_NAME = 'Canvas Agent';

export const DEFAULT_CANVAS_NAME = 'main';

const CANVAS_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isValidCanvasId(canvasId: unknown): canvasId is string {
  return typeof canvasId === 'string' && CANVAS_ID_PATTERN.test(canvasId);
}

/**
 * Turns a canvas name someone typed, such as "Team Board", into the id used for the workflow and
 * the channel: lower case, with anything other than letters and digits collapsed to a hyphen.
 * Returns `undefined` when nothing usable is left.
 */
export function canvasIdFromName(name: string | null | undefined): string | undefined {
  const id = (name ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return isValidCanvasId(id) ? id : undefined;
}

/**
 * Picks the canvas: the name from the URL if there is one, else the configured default
 * (the CANVAS_NAME environment variable), else "main".
 */
export function resolveCanvasId(fromUrl: string | null | undefined, fromEnv: string | null | undefined): string {
  return canvasIdFromName(fromUrl) ?? canvasIdFromName(fromEnv) ?? DEFAULT_CANVAS_NAME;
}

/** One long-lived workflow per canvas. */
export function workflowIdForCanvas(canvasId: string): string {
  if (!isValidCanvasId(canvasId)) throw new Error(`Invalid canvas id: ${String(canvasId)}`);
  return `canvas-${canvasId}`;
}

const AGENT_ID_PATTERN = /^[a-z0-9]{6,16}$/;

export function isValidAgentId(agentId: unknown): agentId is string {
  return typeof agentId === 'string' && AGENT_ID_PATTERN.test(agentId);
}

/**
 * An agent on the canvas is a child workflow of the canvas's workflow. Its workflow id names its
 * own channel, which carries its chat, through the same CHANNEL_NAMESPACE template.
 */
export function agentWorkflowId(canvasId: string, agentId: string): string {
  if (!isValidCanvasId(canvasId)) throw new Error(`Invalid canvas id: ${String(canvasId)}`);
  if (!isValidAgentId(agentId)) throw new Error(`Invalid agent id: ${String(agentId)}`);
  return `agent-${canvasId}-${agentId}`;
}

/**
 * The canvas's Ably channel, from the CHANNEL_NAMESPACE template (for example `ai:{workflowId}`).
 * The channel carries the LiveObjects canvas state and the agent's AI Transport stream.
 */
export function channelNameFor(template: string | undefined, workflowId: string): string {
  const pattern = template?.trim() || DEFAULT_CHANNEL_TEMPLATE;
  if (!pattern.includes('{workflowId}')) {
    throw new Error(`CHANNEL_NAMESPACE must contain {workflowId}, got "${pattern}"`);
  }
  return pattern.replace('{workflowId}', workflowId);
}

/** Spaces keeps members on `<space>::$space` and cursors on `<space>::$cursors`. */
export function spaceNameFor(channelName: string): string {
  return channelName;
}

export function spaceChannelNameFor(channelName: string): string {
  return `${spaceNameFor(channelName)}::$space`;
}

/** Message name the workflow publishes (through the Temporal plugin) after each canvas action. */
export const ACTION_MESSAGE_NAME = 'canvas.action';
/** Message name the workflow publishes when a turn starts and ends. */
export const TURN_MESSAGE_NAME = 'canvas.turn';
