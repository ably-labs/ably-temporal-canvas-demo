/**
 * What changed on the canvas between two snapshots, in words. An agent is told this when the
 * canvas changes, so it can decide whether its job calls for it to act.
 *
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import { type CanvasSnapshot, lineEndpoints, type Shape } from './canvas.js';

const MAX_LISTED = 25;

function name(shape: Shape): string {
  const words = shape.text ? ` "${shape.text.slice(0, 40)}"` : '';
  return `${shape.color} ${shape.kind}${words} (id "${shape.id}")`;
}

function place(shape: Shape): string {
  if (shape.kind === 'line') {
    const [from, to] = lineEndpoints(shape);
    return `from x=${from.x}, y=${from.y} to x=${to.x}, y=${to.y}`;
  }
  return `at x=${shape.x}, y=${shape.y}, ${shape.width} wide and ${shape.height} high`;
}

/** How one shape differs, or nothing if it is the same. Stacking order alone is not a change worth telling. */
function describeEdit(before: Shape, after: Shape): string | undefined {
  const edits: string[] = [];
  if (before.kind !== after.kind) edits.push(`turned from a ${before.kind} into a ${after.kind}`);
  if (before.color !== after.color) edits.push(`recoloured from ${before.color} to ${after.color}`);
  if (before.text !== after.text) edits.push(after.text ? `given the text "${after.text.slice(0, 60)}"` : 'had its text removed');
  const moved = before.x !== after.x || before.y !== after.y;
  const resized = before.width !== after.width || before.height !== after.height || before.flip !== after.flip;
  if (resized) edits.push(`resized, and is now ${place(after)}`);
  else if (moved) edits.push(`moved from x=${before.x}, y=${before.y} to x=${after.x}, y=${after.y}`);
  if (edits.length === 0) return undefined;
  return `The ${name(after)} was ${edits.join(', and ')}.`;
}

/**
 * The changes from `before` to `after`, one sentence each: shapes added, removed and edited, and
 * the background. Empty when nothing an agent could care about has changed.
 */
export function describeChanges(before: CanvasSnapshot, after: CanvasSnapshot): string[] {
  const earlier = new Map(before.shapes.map((shape) => [shape.id, shape]));
  const later = new Map(after.shapes.map((shape) => [shape.id, shape]));
  const changes: string[] = [];

  for (const shape of after.shapes) {
    if (!earlier.has(shape.id)) changes.push(`A ${name(shape)} was added ${place(shape)}.`);
  }
  for (const shape of before.shapes) {
    if (!later.has(shape.id)) changes.push(`The ${name(shape)} was removed.`);
  }
  for (const shape of after.shapes) {
    const previous = earlier.get(shape.id);
    const edit = previous && describeEdit(previous, shape);
    if (edit) changes.push(edit);
  }
  if (before.background !== after.background) {
    changes.push(`The background was changed from ${before.background} to ${after.background}.`);
  }

  if (changes.length <= MAX_LISTED) return changes;
  return [...changes.slice(0, MAX_LISTED), `And ${changes.length - MAX_LISTED} more changes.`];
}

/** A short line for the chat about a change an agent has decided to act on. */
export function summariseChanges(described: string[], by: string[]): string {
  // Shape ids are for the model. People reading the chat do not need them.
  const changes = described.map((change) => change.replace(/ \(id "[^"]*"\)/g, ''));
  const who = by.length === 0 ? '' : ` by ${by.join(' and ')}`;
  if (changes.length === 1) return `Noticed a change${who}: ${changes[0]}`;
  return `Noticed ${changes.length} changes${who}. ${changes.slice(0, 3).join(' ')}${changes.length > 3 ? ' …' : ''}`;
}
