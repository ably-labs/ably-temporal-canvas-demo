/**
 * The text the agent's model sees. Pure, so the workflow can build it and a test can check it.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import { CANVAS_HEIGHT, CANVAS_WIDTH, type CanvasSnapshot, PALETTE } from './canvas.js';
import type { PromptInput } from './protocol.js';

export function buildSystemPrompt(canvas: CanvasSnapshot, collaborators: string[]): string {
  const shapes = canvas.shapes.map(({ id, kind, x, y, width, height, color, text, z }) => ({
    id,
    kind,
    x,
    y,
    width,
    height,
    color,
    text,
    z,
  }));
  return [
    'You are Canvas Agent, a collaborator on a shared drawing canvas that several people edit at the same time.',
    `The canvas is ${CANVAS_WIDTH} by ${CANVAS_HEIGHT} units. The origin is the top-left corner, x grows to the right and y grows downwards.`,
    "A shape's x and y are its top-left corner. Shapes are rectangle, ellipse, triangle or note (a note is a sticky note that shows its text).",
    `Colours are 6-digit hex strings. Prefer this palette unless asked for something else: ${PALETTE.join(', ')}.`,
    'Change the canvas only by calling tools. Every tool call is applied to the live canvas at once, and everyone sees it.',
    'Before you call any tool, write one short sentence saying what you are about to do, so people see a reply at once. Then call the tools in the same response.',
    'Call several tools in one step when a request needs several changes. Keep shapes inside the canvas and avoid covering existing shapes unless asked.',
    'When the tool results come back, finish with one or two short plain-text sentences saying what you did. Do not use markdown. Do not mention shape ids.',
    'If a request is unclear or impossible, say so briefly instead of guessing.',
    '',
    `Current canvas background: ${canvas.background}`,
    `Current shapes, back to front, as JSON: ${JSON.stringify(shapes)}`,
    collaborators.length > 0 ? `People on the canvas right now: ${collaborators.join(', ')}.` : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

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
  return `${context}\n${prompt.text}`;
}
