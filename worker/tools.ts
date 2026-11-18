/**
 * The tools the model can call. They have no `execute`: the model step ends when the model calls
 * them, the activity returns the calls to the workflow, and the workflow applies each one to
 * LiveObjects through the Ably Temporal plugin.
 */
import { tool } from 'ai';
import { z } from 'zod';
import { BOX_KINDS, CANVAS_HEIGHT, CANVAS_WIDTH } from '../shared/canvas.js';

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('A 6-digit hex colour, for example #3b82f6.');
const kind = z.enum(BOX_KINDS);
const x = z.number().min(0).max(CANVAS_WIDTH).describe('Left edge, in canvas units.');
const y = z.number().min(0).max(CANVAS_HEIGHT).describe('Top edge, in canvas units.');
const width = z.number().min(10).max(CANVAS_WIDTH);
const height = z.number().min(10).max(CANVAS_HEIGHT);
const text = z.string().max(200).describe('The words of a text shape or a note. Required for a text shape.');
const id = z.string().describe('The id of an existing shape.');

export const canvasTools = {
  create_shape: tool({
    description: 'Add a new shape to the canvas. Use kind "text" to write words on the canvas.',
    inputSchema: z.object({ kind, x, y, width, height, color, text: text.optional() }),
  }),
  create_line: tool({
    description: 'Draw a straight line between two points on the canvas.',
    inputSchema: z.object({
      x1: x.describe('X of the first end.'),
      y1: y.describe('Y of the first end.'),
      x2: x.describe('X of the second end.'),
      y2: y.describe('Y of the second end.'),
      color,
    }),
  }),
  update_shape: tool({
    description:
      'Change properties of an existing shape. Pass only the properties to change: colour, position, size, kind, text or stacking order.',
    inputSchema: z.object({
      id,
      color: color.optional(),
      kind: kind.optional(),
      x: x.optional(),
      y: y.optional(),
      width: width.optional(),
      height: height.optional(),
      text: text.optional(),
      bringToFront: z.boolean().optional().describe('Move the shape in front of every other shape.'),
    }),
  }),
  delete_shape: tool({
    description: 'Remove a shape from the canvas.',
    inputSchema: z.object({ id }),
  }),
  set_background: tool({
    description: 'Change the background colour of the whole canvas.',
    inputSchema: z.object({ color }),
  }),
};

/** The name of the tool an agent keeps its notes with. The workflow handles it: it changes no shape. */
export const REMEMBER_TOOL = 'remember';

/** The name of the tool an agent sends a push notification with. The workflow handles it. */
export const NOTIFY_TOOL = 'notify_person';

/** The tools of an agent on the canvas: the canvas tools, its notes, and notifications. */
export const agentTools = {
  ...canvasTools,
  [REMEMBER_TOOL]: tool({
    description:
      'Save notes to yourself. They are given back to you every time you look at the canvas again, and they replace your earlier notes, so write everything you still need. Use them for what the canvas does not show: which things are yours, what you have done, what you are waiting for, what you plan to do next.',
    inputSchema: z.object({ notes: z.string().max(800).describe('Your notes, in a few short sentences.') }),
  }),
  [NOTIFY_TOOL]: tool({
    description:
      'Send a push notification to a person who has asked you for something and is not on the canvas now. It reaches their browser even with the canvas closed. Someone who is on the canvas is not notified: they can already see what you do.',
    inputSchema: z.object({
      name: z.string().describe('The name of the person, as it appears with their request.'),
      message: z.string().max(200).describe('What they need to know, in one short sentence that makes sense on its own.'),
    }),
  }),
};
