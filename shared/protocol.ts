/**
 * Types that cross process boundaries: browser -> API -> workflow -> activities -> channel.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

/** What the user pointed at when they asked the agent for something. */
export type PromptTarget =
  | { type: 'shape'; shapeId: string }
  | { type: 'point'; x: number; y: number }
  | { type: 'canvas' };

export interface PromptUser {
  clientId: string;
  name: string;
}

/** One request to the agent. `id` doubles as the turn id and the AI Transport `requestId`. */
export interface PromptInput {
  id: string;
  text: string;
  target: PromptTarget;
  user: PromptUser;
}

export interface PromptRequestBody {
  canvasId: string;
  prompt: PromptInput;
}

/** Published by the workflow, through the Temporal plugin, after it applies one tool call. */
export interface ActionEvent {
  turnId: string;
  toolCallId: string;
  tool: string;
  ok: boolean;
  summary: string;
}

/** Published by the workflow, through the Temporal plugin, when a turn starts and ends. */
export interface TurnEvent {
  turnId: string;
  status: 'started' | 'completed' | 'failed';
  error?: string;
}

/**
 * Headers the worker's activities put on every AI Transport message, under `extras.headers`.
 * `activityId` and `attempt` let clients drop the output of a superseded activity attempt.
 */
export interface StreamHeaders {
  requestId: string;
  step: number;
  activityId: string;
  attempt: number;
}

export const MAX_PROMPT_LENGTH = 1000;

export function validatePrompt(value: unknown): PromptInput {
  const prompt = value as Partial<PromptInput> | undefined;
  if (!prompt || typeof prompt !== 'object') throw new Error('prompt is required');
  if (typeof prompt.id !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(prompt.id)) throw new Error('prompt.id is invalid');
  if (typeof prompt.text !== 'string' || !prompt.text.trim()) throw new Error('prompt.text is required');
  if (prompt.text.length > MAX_PROMPT_LENGTH) throw new Error('prompt.text is too long');
  const user = prompt.user;
  if (!user || typeof user.clientId !== 'string' || typeof user.name !== 'string') {
    throw new Error('prompt.user is invalid');
  }
  const target = prompt.target;
  let cleanTarget: PromptTarget;
  if (target?.type === 'shape' && typeof target.shapeId === 'string') {
    cleanTarget = { type: 'shape', shapeId: target.shapeId };
  } else if (target?.type === 'point' && Number.isFinite(target.x) && Number.isFinite(target.y)) {
    cleanTarget = { type: 'point', x: Math.round(target.x), y: Math.round(target.y) };
  } else {
    cleanTarget = { type: 'canvas' };
  }
  return {
    id: prompt.id,
    text: prompt.text.trim(),
    target: cleanTarget,
    user: { clientId: user.clientId.slice(0, 64), name: user.name.slice(0, 40) },
  };
}
