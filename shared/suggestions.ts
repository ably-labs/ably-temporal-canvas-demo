/**
 * Suggestions for an agent to add to the canvas: a name and a job, worked out by a model from what
 * is on the canvas. Pure, so the workflow can use it and a test can check it.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import type { CanvasSnapshot, Point } from './canvas.js';
import { describeCanvas } from './agent-prompt.js';

export interface AgentSuggestion {
  name: string;
  job: string;
}

export const SUGGEST_WORKFLOW_TYPE = 'suggestAgentsWorkflow';
/** Suggestions are wanted while a form is open, so they come from the fastest model. */
export const SUGGESTION_MODEL = 'anthropic/claude-haiku-5.5';
export const SUGGESTION_COUNT = 3;
export const MAX_SUGGESTED_NAME = 16;
export const MAX_SUGGESTED_JOB = 240;
const MAX_TAKEN_NAMES = 30;

export interface SuggestionRequest {
  canvas: CanvasSnapshot;
  /** Names of the agents already on the canvas. A suggestion uses none of them. */
  takenNames: string[];
  /** Where the new agent will stand. */
  point?: Point;
}

export function buildSuggestionPrompt({ canvas, takenNames, point }: SuggestionRequest): { system: string; prompt: string } {
  const system = [
    'You suggest agents that a person could add to a shared drawing canvas.',
    'An agent is a small character that stands on the canvas. It is given a name and a job, and carries the job out with drawing tools: it can create, move, resize, recolour and delete rectangles, ellipses, triangles, sticky notes, single lines of text and straight lines. It goes on watching the canvas, and acts again whenever the canvas changes. So it can take its turn in a game, answer what people draw, or keep part of the canvas in order. It cannot do anything off the canvas.',
    'You are given the shapes as a list with coordinates. First work out what a person looking at the canvas would see: lines that cross make a grid or a board, shapes that overlap make a drawing, text near a shape labels it, and a board with pieces on it is a game, perhaps already under way.',
    `Then suggest ${SUGGESTION_COUNT} agents that would be useful or fun on this canvas as it is now. Make them clearly different from each other. On a game board, for example: one that plays a side against the person and says which pieces are its own, one that referees or keeps the score, and one that gives the person hints. On a drawing: one that adds to it, one that tidies or labels it, and one that reacts to changes. On an empty canvas: three different things to start, such as a game to set up and play, a drawing to make, and a puzzle to pose.`,
    'For each agent give:',
    `- "name": one short word that suits the job, at most 12 letters. Do not use a name that is taken.`,
    `- "job": what to tell the agent, written to it as an instruction, in one or two short sentences of at most 150 characters together. Be specific to this canvas, and call things what they are ("the noughts and crosses board", "the red house"). Never give shape ids or coordinates. For a game, say which side the agent plays and that it waits for the other player's move.`,
    `Reply with a JSON array of ${SUGGESTION_COUNT} objects with the keys "name" and "job", and nothing else.`,
  ].join('\n');
  const taken = takenNames.slice(0, MAX_TAKEN_NAMES);
  const prompt = [
    taken.length > 0 ? `Names that are taken: ${taken.join(', ')}.` : 'No names are taken.',
    point ? `The new agent will stand at x ${Math.round(point.x)}, y ${Math.round(point.y)}.` : '',
    '',
    canvas.shapes.length === 0 ? 'The canvas is empty.' : 'The canvas right now:',
    describeCanvas(canvas),
  ]
    .filter((line, index) => line !== '' || index === 2)
    .join('\n');
  return { system, prompt };
}

const clean = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/**
 * Reads the model's answer. Anything that is not a usable suggestion is dropped, so the answer may
 * be empty: the form then offers its fixed suggestions.
 */
export function parseSuggestions(answer: string, takenNames: string[] = []): AgentSuggestion[] {
  const start = answer.indexOf('[');
  const end = answer.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let items: unknown;
  try {
    items = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];

  const used = new Set(takenNames.map((name) => name.toLowerCase()));
  const suggestions: AgentSuggestion[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const name = clean((item as { name?: unknown }).name).slice(0, MAX_SUGGESTED_NAME).trim();
    const job = clean((item as { job?: unknown }).job).slice(0, MAX_SUGGESTED_JOB).trim();
    if (!name || !job || used.has(name.toLowerCase())) continue;
    used.add(name.toLowerCase());
    suggestions.push({ name, job });
    if (suggestions.length === SUGGESTION_COUNT) break;
  }
  return suggestions;
}

/** Trims what a browser sent with a request for suggestions. */
export function cleanTakenNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim().slice(0, 24))
    .filter(Boolean)
    .slice(0, MAX_TAKEN_NAMES);
}
