/**
 * Types that cross process boundaries: browser -> API -> workflow -> activities -> channel.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

import { isAgentModel } from './models.js';

/** What the user pointed at when they asked the agent for something. */
export type PromptTarget =
  /** One or more selected shapes. */
  | { type: 'shapes'; shapeIds: string[] }
  /** One shape. Kept so conversations stored before multi-select still read. */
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
  /**
   * Set by an agent's workflow, never by a browser, when the turn is the agent acting on a change
   * to the canvas and not on a message. `text` then says what the agent noticed.
   */
  trigger?: 'change';
  /** With `trigger: 'change'`: what changed on the canvas, one sentence each. */
  changes?: string[];
  /** With `trigger: 'change'`: the standing goal the canvas no longer meets. */
  goal?: string;
}

/** The name a turn carries when it was started by a change to the canvas, not by a person. */
export const CANVAS_OBSERVER: PromptUser = { clientId: 'canvas', name: 'Canvas' };

/** Tells a canvas's agents that the canvas has changed. */
export interface CanvasChangeNotice {
  /** Who made the change: a person's name, or an agent's. */
  by: string;
  /**
   * How many agent reactions led to this change. A person's edit is 0. An agent that acts on a
   * change passes on one more, and agents stop reacting past a limit, so two agents with clashing
   * jobs cannot set each other off for ever.
   */
  hops: number;
  /** The agent that made the change, which is not told about its own work. */
  sourceAgentId?: string;
}

export interface CanvasChangedBody {
  canvasId: string;
  by: string;
}

export interface PromptRequestBody {
  canvasId: string;
  /** The agent on the canvas to ask. Without it, the prompt goes to the canvas's own agent. */
  agentId?: string;
  prompt: PromptInput;
}

/** An agent to put on the canvas. The browser picks the id, and creates the sprite in LiveObjects. */
export interface NewAgent {
  id: string;
  name: string;
  x: number;
  y: number;
  color: string;
  /** The model the agent uses. Unset, it uses the default. */
  model?: string;
}

/** Sets the model an agent uses from now on. */
export interface SetModelBody {
  canvasId: string;
  /** The agent on the canvas. Without it, the model is for the canvas's own agent. */
  agentId?: string;
  model: string;
}

export interface AddAgentBody {
  canvasId: string;
  agent: NewAgent;
  /** What the agent is for. It becomes the first message of the chat with the agent. */
  job: PromptInput;
}

export const MAX_TARGET_SHAPES = 50;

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
 * One turn of the conversation as the canvas's workflow stores it: the prompt, the agent's reply
 * so far and the actions it took.
 */
export interface StoredTurn {
  id: string;
  user: PromptUser;
  target: PromptTarget;
  prompt: string;
  /** The reply text of each finished model step, by step index. */
  replies: string[];
  actions: ActionEvent[];
  status: 'running' | 'completed' | 'failed';
  error?: string;
  /** The agent started this turn itself, on a change to the canvas. */
  trigger?: 'change';
}

/**
 * The conversation the workflow keeps, in place of a database. `serial` is the channel serial of
 * the last message the stored turns account for. A client shows the stored turns, then rewinds the
 * channel to `serial` to receive everything newer, including a reply that is still streaming.
 */
export interface StoredConversation {
  turns: StoredTurn[];
  serial?: string;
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
  if (target?.type === 'shapes' && Array.isArray(target.shapeIds)) {
    const shapeIds = [...new Set(target.shapeIds.filter((id): id is string => typeof id === 'string' && id.length <= 24))];
    cleanTarget = shapeIds.length > 0 ? { type: 'shapes', shapeIds: shapeIds.slice(0, MAX_TARGET_SHAPES) } : { type: 'canvas' };
  } else if (target?.type === 'shape' && typeof target.shapeId === 'string') {
    cleanTarget = { type: 'shapes', shapeIds: [target.shapeId] };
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

export function validateNewAgent(value: unknown): NewAgent {
  const agent = value as Partial<NewAgent> | undefined;
  if (!agent || typeof agent !== 'object') throw new Error('agent is required');
  if (typeof agent.id !== 'string' || !/^[a-z0-9]{6,16}$/.test(agent.id)) throw new Error('agent.id is invalid');
  if (typeof agent.name !== 'string' || !agent.name.trim()) throw new Error('agent.name is required');
  if (!Number.isFinite(agent.x) || !Number.isFinite(agent.y)) throw new Error('agent position is invalid');
  if (typeof agent.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(agent.color)) throw new Error('agent.color is invalid');
  return {
    id: agent.id,
    name: agent.name.trim().slice(0, 24),
    x: Math.round(agent.x as number),
    y: Math.round(agent.y as number),
    color: agent.color.toLowerCase(),
    // Only a model on the list is passed on. Anything else means the default.
    ...(isAgentModel(agent.model) ? { model: agent.model } : {}),
  };
}
