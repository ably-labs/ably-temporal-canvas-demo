/**
 * Naming shared by the browser, the API functions, the worker and the workflow.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

export const TASK_QUEUE = 'canvas-agent';
export const CANVAS_WORKFLOW_TYPE = 'canvasWorkflow';
export const DEFAULT_CHANNEL_TEMPLATE = 'ai:{workflowId}';
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-4.5';

/** The clientId every worker uses when the agent enters a canvas's space. */
export const AGENT_CLIENT_ID = 'canvas-agent';
export const AGENT_NAME = 'Canvas Agent';

const CANVAS_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isValidCanvasId(canvasId: unknown): canvasId is string {
  return typeof canvasId === 'string' && CANVAS_ID_PATTERN.test(canvasId);
}

/** One long-lived workflow per canvas. */
export function workflowIdForCanvas(canvasId: string): string {
  if (!isValidCanvasId(canvasId)) throw new Error(`Invalid canvas id: ${String(canvasId)}`);
  return `canvas-${canvasId}`;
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
