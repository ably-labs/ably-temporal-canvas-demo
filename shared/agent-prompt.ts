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

/** Who the model is: the canvas's own agent, or an agent that people put on the canvas. */
export interface AgentIdentity {
  name: string;
  /** True for an agent with a sprite on the canvas. */
  embodied: boolean;
  /** For an agent on the canvas: the job it was given when it was added. It is all the agent is told to do. */
  job?: string;
}

/** Instructions only. It is the same for every step of a turn. */
export function buildSystemPrompt(
  collaborators: string[],
  identity: AgentIdentity = { name: 'Canvas Agent', embodied: false },
  /** The people the agent has worked for who are not on the canvas now. Only an agent on the canvas has them. */
  away: string[] = [],
): string {
  const who = identity.embodied
    ? [
        `You are ${identity.name}, an agent that lives on a shared drawing canvas as a small character. Several people, and other agents, edit the canvas at the same time.`,
        `Your job, as it was given to you when you were added to the canvas: ${identity.job ?? ''}`,
        'Do your job, and keep to it when later messages ask for more.',
        'Look before you act. The canvas is rarely empty, and what is on it may already be part of what your job needs: a board to play on, a drawing to add to, a row to extend. Work out what the shapes form together, use what is there, and never make again something the canvas already has.',
        'You are told each time the canvas changes, whoever changed it: a person or another agent. Nobody is asking you for anything then. Work out from your job and from this conversation what the change asks of you, and do it without being asked: put right what the change undid, deal with a shape that was added, take your turn in a game. Many changes ask nothing of you. Then call no tools, and say in one short sentence that there is nothing for you to do.',
        'This conversation is all you remember. It shows what you were asked and what you have done so far.',
        'People leave the canvas, and you go on working. Someone who is not on the canvas sees nothing you do or say. When such a person needs to know something, send them a notification with notify_person: you have finished what they asked for, you need something from them before you can go on, or the canvas has changed in a way that matters to what they asked for. You can notify only people who have asked you for something. Never notify someone who is on the canvas, and do not notify anyone about each routine step of work that is still going on. Write the message as one short sentence that makes sense to someone who has not seen the canvas since they left.',
      ]
    : [`You are ${identity.name}, a collaborator on a shared drawing canvas that several people edit at the same time.`];
  return [
    ...who,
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
    away.length > 0 ? `People you have worked for who are not on the canvas right now: ${away.join(', ')}.` : '',
  ]
    .filter((line, index, lines) => line !== '' || (index > 0 && index < lines.length - 1))
    .join('\n');
}

/** The request, with the canvas as it is before the agent does anything. */
export function buildUserPrompt(prompt: PromptInput, canvas: CanvasSnapshot): string {
  if (prompt.trigger === 'change') {
    return [
      'This is not a message from a person. The canvas has changed since you last looked at it.',
      '',
      'What changed:',
      ...(prompt.changes ?? []).map((change) => `- ${change}`),
      '',
      'The canvas right now, with those changes already in it, before you make any change of your own:',
      describeCanvas(canvas),
      '',
      'Decide what this asks of you, going by your job and by this conversation.',
      'If it asks something, do it now. That can mean changing shapes you dealt with before, for example moving them to make room for a new one, and not only the shapes that changed. Change only what your job covers, and leave everything else as it is.',
      'If it asks nothing, say so in one short sentence and call no tools.',
    ].join('\n');
  }

  const { target, user } = prompt;
  const selected = target.type === 'shapes' ? target.shapeIds : [];
  let context: string;
  if (selected.length > 0) {
    const found = selected.flatMap((id) => canvas.shapes.filter((shape) => shape.id === id));
    const missing = selected.length - found.length;
    const gone = missing === 0 ? '' : ` (${missing} more ${missing === 1 ? 'has' : 'have'} since been deleted)`;
    if (found.length === 0) {
      context = `${user.name} selected ${selected.length === 1 ? 'a shape that has' : 'shapes that have'} since been deleted and asks:`;
    } else if (found.length === 1) {
      const [shape] = found;
      context = `${user.name} selected the shape with id "${shape.id}" (a ${shape.color} ${shape.kind})${gone} and asks:`;
    } else {
      const list = found.map((shape) => `"${shape.id}" (a ${shape.color} ${shape.kind})`).join(', ');
      context = `${user.name} selected ${found.length} shapes, with ids ${list}${gone}. The request is about all of them. ${user.name} asks:`;
    }
  } else if (target.type === 'point') {
    // The job of an agent that has just been put on the canvas. Where it was put is not where to work.
    context = [
      `${user.name} has just added you to the canvas, and put you at x=${target.x}, y=${target.y}.`,
      'Where you stand is only where you were put. It does not say where to work: work where the things your job is about are.',
      `${user.name} gave you this job:`,
    ].join(' ');
  } else {
    context = `${user.name} asks about the whole canvas:`;
  }
  return [
    'The canvas right now, before you make any change:',
    describeCanvas(canvas),
    '',
    context,
    prompt.text,
  ].join('\n');
}

/**
 * The canvas after a step's tool calls, for the model's next step. It follows the tool results in
 * the conversation, and says that the agent's own changes are part of it.
 */
export function buildCanvasUpdate(canvas: CanvasSnapshot, appliedChanges: number): string {
  const yours =
    appliedChanges === 0
      ? 'You made no change to it just now. It includes'
      : `This state already includes ${appliedChanges === 1 ? 'the 1 change you just made' : `the ${appliedChanges} changes you just made`}, and`;
  return [
    `The canvas now. ${yours} any edits other people made meanwhile.`,
    'Do not repeat a change that is already shown here. If the request is done, reply without calling tools.',
    describeCanvas(canvas),
  ].join('\n');
}
