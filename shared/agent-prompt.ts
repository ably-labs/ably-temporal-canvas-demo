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
        'The first message of this conversation is the job you were given when you were added to the canvas. Do it, and keep to it when later messages ask for more.',
        'Look before you act. The canvas is rarely empty, and what is on it may already be part of what your job needs: a board to play on, a drawing to add to, a row to extend. Work out what the shapes form together, use what is there, and never make again something the canvas already has.',
        'You keep notes to yourself with the remember tool, and they are given back to you each time you look at the canvas. The canvas shows where things are, but not what they mean to you. So note what you cannot read off it: which things are yours, what you have done so far, what you are waiting for and what you mean to do next. Save them in the same response as your other tool calls, whenever any of that changes.',
        'Your job is a standing goal for the canvas, and you are told when the canvas changes. When a change leaves the canvas short of that goal, put it right without being asked. When it does not, leave the canvas alone.',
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
      'This is not a message from a person. The canvas has changed since you last looked at it, and it no longer meets your standing goal.',
      prompt.goal ? `Your standing goal: ${prompt.goal}` : '',
      '',
      'What changed:',
      ...(prompt.changes ?? []).map((change) => `- ${change}`),
      '',
      'The canvas right now, with those changes already in it, before you make any change of your own:',
      describeCanvas(canvas),
      '',
      ...notesLines(prompt.notes),
      ...readingLines(prompt.reading),
      'Make the whole canvas meet your goal again. That can mean changing shapes you dealt with before, for example moving them to make room for a new one, and not only the shapes that changed.',
      'Change only what the goal covers, and leave everything else as it is.',
      'If on a closer look the canvas already meets the goal, say so in one short sentence and call no tools.',
    ]
      .filter((line, index) => line !== '' || index > 1)
      .join('\n');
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
    ...notesLines(prompt.notes),
    ...readingLines(prompt.reading),
    context,
    prompt.text,
  ].join('\n');
}

/** The agent's notes to itself from earlier turns, given back to it with what it is about to act on. */
function notesLines(notes: string | undefined): string[] {
  if (!notes?.trim()) return [];
  return ['Your notes to yourself, from earlier:', notes.trim(), ''];
}

/** The agent's own reading of the canvas, given back to it with the request it is about to act on. */
function readingLines(reading: string | undefined): string[] {
  if (!reading?.trim()) return [];
  return [
    'What you made of the canvas when you looked at it, a moment ago:',
    reading.trim(),
    'Act on that. Use what is already on the canvas, and do not make again anything it already has.',
    '',
  ];
}

/**
 * Asks an agent to study the canvas before it starts on its job.
 *
 * The canvas is given to the model as a list of shapes with coordinates. Asked to act on a job
 * straight away, the model tends to start from the job ("play tic-tac-toe: I need a board") and
 * not from the list, where four crossing lines are easy to pass over. Asked first what the shapes
 * form, it sees the board. Its answer goes back to it with the job.
 */
export function buildSurveyPrompt(input: { name: string; job: string; canvas: CanvasSnapshot }): { system: string; prompt: string } {
  const system = [
    `You are ${input.name}, an agent that has just been added to a shared drawing canvas and given a job. Before you do anything, study the canvas as it is.`,
    'You are given the shapes as a list with coordinates. Work out what a person looking at the canvas would see:',
    '- What the shapes form together. Lines that cross make a grid or a board: say how many rows and columns, and give the bounds of each cell. Shapes that overlap or touch make a drawing: say what of. Shapes in a line make a row. Text near a shape labels it.',
    '- Which of the things your job needs are already on the canvas, and where. These are to be used as they are, not made again.',
    '- What your job needs that is not there yet.',
    '- What the right first move is. It may be to do nothing yet: for example, to wait for the other player to move.',
    'Answer in plain sentences, at most 120 words, with the coordinates you will need. Do not call tools, and do not start on the job.',
  ].join('\n');
  const prompt = [`Your job: ${input.job}`, '', 'The canvas right now:', describeCanvas(input.canvas)].join('\n');
  return { system, prompt };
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

/**
 * What an agent on the canvas keeps true, worked out from its job.
 *
 * A job is an instruction ("order all shapes along the bottom"). Whether a later change matters
 * is hard to judge from an instruction, and easy to judge from the state the instruction is
 * after ("every shape is in a row along the bottom, smallest to largest"). So an agent restates
 * its job as that state once, and from then on checks the canvas against it.
 */
export interface StandingGoal {
  /** Whether the agent keeps the goal true as the canvas changes. False for a job that is done once and for all. */
  watch: boolean;
  /** The state of the canvas the agent keeps, in one or two sentences that cover shapes added later. */
  goal: string;
}

/** Asks the model to restate an agent's job as a standing goal. */
export function buildGoalPrompt(input: { name: string; job: string; laterRequests: string[] }): { system: string; prompt: string } {
  const system = [
    `You are ${input.name}, an agent that lives on a shared drawing canvas. People and other agents keep changing the canvas after you have done your job.`,
    'Restate your job as a standing goal: the state of the canvas that your job is there to bring about, described so that it can be checked at any later moment, whatever has been added or changed since.',
    '',
    'Set "watch" to true when shapes that are added or edited later could make that state untrue. That is the case when the job:',
    '- is about all, every or any shape, or about every shape of some kind ("order all shapes", "make the circles blue", "whenever you find a triangle");',
    '- sets a rule, an arrangement or a condition: an order, a grouping, an alignment, a spacing, a colour rule, labels, a limit;',
    '- says whenever, always, keep, make sure, never, or the like.',
    'A job written as a single command is still standing when it speaks of all shapes: "Order all shapes by size" means every shape, including ones added afterwards.',
    '',
    'Set "watch" to false only when the job is to make one particular thing, or to change particular shapes that exist now, so that nothing added or changed later can undo it or add to it: "draw a house", "make this rectangle red", "what is on the canvas?".',
    'A later request that tells you to stop watching, or to do something once only, turns it off. When you are unsure, set it to true.',
    '',
    'Write "goal" as one or two plain sentences about the canvas, starting with what must be true, for example "Every shape on the canvas sits in one row along the bottom edge, ordered from smallest on the left to largest on the right." Include later requests that changed the job.',
    'Answer with JSON on one line and nothing else: {"watch": true or false, "goal": "…"}',
  ].join('\n');
  const prompt = [
    `Your job, as it was given to you: ${input.job}`,
    input.laterRequests.length > 0 ? `Later requests to you, oldest first: ${input.laterRequests.map((request) => `"${request}"`).join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { system, prompt };
}

/**
 * Reads the model's answer to {@link buildGoalPrompt}. An answer that cannot be read means the
 * agent watches, with its job as its goal: watching when it need not costs a little, and not
 * watching when it should is the agent failing at its job.
 */
export function parseGoal(answer: string, job: string): StandingGoal {
  const fallback: StandingGoal = { watch: true, goal: job };
  const json = /\{[\s\S]*\}/.exec(answer)?.[0];
  if (!json) return fallback;
  try {
    const parsed = JSON.parse(json) as { watch?: unknown; goal?: unknown };
    const goal = typeof parsed.goal === 'string' && parsed.goal.trim() ? parsed.goal.trim().slice(0, 400) : job;
    return { watch: parsed.watch !== false, goal };
  } catch {
    return fallback;
  }
}

export const REACT = 'ACT';
export const IGNORE = 'IGNORE';

/**
 * Asks an agent on the canvas whether the canvas still meets its standing goal, now that it has
 * changed. It answers before it does anything, so a change that leaves the goal met costs one
 * short reply and nothing appears in its chat. Only when it answers ACT does it take a turn.
 *
 * The question is about the state of the canvas, not about whether the change is relevant:
 * "is every shape in the row?" has a checkable answer, and "does this change matter?" does not.
 */
export function buildReactionDecisionPrompt(input: {
  name: string;
  goal: string;
  /** The agent's notes to itself about its own state. */
  notes?: string;
  changes: string[];
  canvas: CanvasSnapshot;
}): { system: string; prompt: string } {
  const system = [
    `You are ${input.name}, an agent that lives on a shared drawing canvas. You keep a standing goal true while people and other agents change the canvas.`,
    'The canvas has just changed. Check whether the canvas, as it is now, meets your goal.',
    '- Check every shape your goal covers, starting with the ones that were added or edited. A shape that was just added has not been dealt with by you yet.',
    '- If any shape your goal covers does not meet it, the goal is not met, even when everything else is in place.',
    '- A change that undoes something you did means the goal is not met.',
    '- The goal is met only if you can see that every shape it covers satisfies it. Changes to shapes the goal does not cover do not matter.',
    '- Use your notes. They say what the canvas cannot: which things are yours, what you have done and what you were waiting for. If what you were waiting for has now happened, the goal is not met until you have acted on it.',
    '- When you cannot tell, treat the goal as not met.',
    `Answer in at most three short sentences of checking, then a last line that is exactly "DECISION: ${REACT}" if the goal is not met and you must act, or "DECISION: ${IGNORE}" if the goal is met.`,
  ].join('\n');
  const prompt = [
    `Your standing goal: ${input.goal}`,
    '',
    ...notesLines(input.notes),
    'What changed on the canvas since you last looked:',
    ...input.changes.map((change) => `- ${change}`),
    '',
    'The canvas right now, with those changes in it:',
    describeCanvas(input.canvas),
  ].join('\n');
  return { system, prompt };
}

/**
 * Reads the model's answer: its last "DECISION:" line. An answer with no clear decision means act.
 * The agent only asks when it has a goal to keep, and its turn can still find nothing to do.
 */
export function parseReactionDecision(answer: string): { act: boolean; reason: string } {
  const reason = answer.trim().replace(/\s*DECISION:.*$/is, '').replace(/\s+/g, ' ').slice(0, 300);
  const decisions = [...answer.matchAll(/DECISION:\W*(ACT|IGNORE)\b/gi)];
  const last = decisions.at(-1);
  return { act: last ? last[1].toUpperCase() === REACT : true, reason };
}
