/**
 * The text the agent's model sees. Pure, so the workflow can build it and a test can check it.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 *
 * The canvas state goes into the conversation, never into the system prompt. A model reads the
 * system prompt as how things stood before the conversation began. When the system prompt showed
 * the canvas as it was after the model's own tool calls, the model took its own edits for the
 * starting point: it resized a shape again, and reported a drawing it had just made as already
 * there. In the conversation, each snapshot has a place in time, and says what it includes.
 */
import { CANVAS_HEIGHT, CANVAS_WIDTH, type CanvasSnapshot, lineEndpoints, PALETTE, type Shape } from './canvas.js';
import type { PromptInput } from './protocol.js';

/** A shape as the model sees it. */
export function describeShapeForModel(shape: Shape) {
  const { id, kind, x, y, width, height, color, text, z } = shape;
  if (kind === 'line') {
    // A line is easier to reason about by its two ends than by its box.
    const [from, to] = lineEndpoints(shape);
    return { id, kind, from, to, color, z };
  }
  return { id, kind, x, y, width, height, color, text, z };
}

export function describeCanvas(canvas: CanvasSnapshot): string {
  return [
    `Background: ${canvas.background}`,
    `Shapes, back to front, as JSON: ${JSON.stringify(canvas.shapes.map(describeShapeForModel))}`,
  ].join('\n');
}

/** Instructions only. It is the same for every step of a turn. */
export function buildSystemPrompt(collaborators: string[]): string {
  return [
    'You are Canvas Agent, a collaborator on a shared drawing canvas that several people edit at the same time.',
    `The canvas is ${CANVAS_WIDTH} by ${CANVAS_HEIGHT} units. The origin is the top-left corner, x grows to the right and y grows downwards.`,
    "A shape's x and y are its top-left corner. Shapes are rectangle, ellipse, triangle, note or text.",
    'A note is a sticky note that shows its text. A text shape is one line of plain text with no background: its colour is the text colour, the font size is 0.6 times its height, and its width should be about 0.34 times its height for each character.',
    'To write words on the canvas, such as a title or a label, create a text shape. Put it over or beside the thing it labels.',
    'Draw a straight line with create_line, which takes its two end points. A line is shown to you by its ends, as "from" and "to". To move one end of a line, delete the line and create a new one.',
    `Colours are 6-digit hex strings. Prefer this palette unless asked for something else: ${PALETTE.join(', ')}.`,
    '',
    'How a request works:',
    '1. The request comes with the canvas as it is before you do anything. Work out every change from that state. For a relative change such as "twice as big", compute the new values from the values in that state.',
    '2. Write one short sentence saying what you are about to do, then call the tools in the same response. Call every tool the request needs in that one response.',
    '3. Each tool call is applied to the live canvas at once, and everyone sees it. A tool result that does not report an error means the change is done. It shows the shape as it is now, after your change.',
    '4. After the tool results you get the canvas again. That state already includes your changes, so shapes you created are in it, and shapes you changed have their new values. Treat it as confirmation. Never repeat or redo a change because the canvas shows its result.',
    '5. Call more tools only if a tool reported an error, or part of the request is still not done. Otherwise finish with one or two short plain-text sentences saying what you did.',
    '',
    'Keep shapes inside the canvas and avoid covering existing shapes unless asked. Do not use markdown. Do not mention shape ids.',
    'If a request is unclear or impossible, say so briefly instead of guessing.',
    collaborators.length > 0 ? `People on the canvas right now: ${collaborators.join(', ')}.` : '',
  ]
    .filter((line, index, lines) => line !== '' || (index > 0 && index < lines.length - 1))
    .join('\n');
}

/** The request, with the canvas as it is before the agent does anything. */
export function buildUserPrompt(prompt: PromptInput, canvas: CanvasSnapshot): string {
  let context: string;
  if (prompt.target.type === 'shape') {
    const shapeId = prompt.target.shapeId;
    const shape = canvas.shapes.find((candidate) => candidate.id === shapeId);
    context = shape
      ? `${prompt.user.name} selected the shape with id "${shape.id}" (a ${shape.color} ${shape.kind}) and asks:`
      : `${prompt.user.name} selected a shape that has since been deleted and asks:`;
  } else if (prompt.target.type === 'point') {
    context = `${prompt.user.name} clicked the empty canvas at x=${prompt.target.x}, y=${prompt.target.y} and asks:`;
  } else {
    context = `${prompt.user.name} asks about the whole canvas:`;
  }
  return ['The canvas right now, before you make any change:', describeCanvas(canvas), '', context, prompt.text].join('\n');
}

/**
 * The canvas after a step's tool calls, for the model's next step. It follows the tool results in
 * the conversation, and says that the agent's own changes are part of it.
 */
export function buildCanvasUpdate(canvas: CanvasSnapshot, appliedChanges: number): string {
  const yours =
    appliedChanges === 1 ? 'the 1 change you just made' : `the ${appliedChanges} changes you just made`;
  return [
    `The canvas now. This state already includes ${yours}, and any edits other people made meanwhile.`,
    'Do not repeat a change that is already shown here. If the request is done, reply without calling tools.',
    describeCanvas(canvas),
  ].join('\n');
}
