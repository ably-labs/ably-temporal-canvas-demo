import { describe, expect, it } from 'vitest';
import {
  buildGoalPrompt,
  buildReactionDecisionPrompt,
  buildUserPrompt,
  parseGoal,
  parseReactionDecision,
} from '../../shared/agent-prompt';
import { type CanvasSnapshot, parseCanvas, type Shape } from '../../shared/canvas';
import { describeChanges, summariseChanges } from '../../shared/canvas-diff';
import { CANVAS_OBSERVER } from '../../shared/protocol';

const shape = (overrides: Partial<Shape> = {}): Shape => ({
  id: 'a1',
  kind: 'triangle',
  x: 100,
  y: 100,
  width: 140,
  height: 120,
  color: '#3b82f6',
  text: '',
  z: 1,
  ...overrides,
});
const canvas = (...shapes: Shape[]): CanvasSnapshot => ({ background: '#f8fafc', shapes });

describe('describeChanges', () => {
  it('says nothing when nothing changed', () => {
    expect(describeChanges(canvas(shape()), canvas(shape()))).toEqual([]);
    expect(describeChanges(canvas(), canvas())).toEqual([]);
  });

  it('describes a shape that was added, with what an agent needs to judge it', () => {
    const [change] = describeChanges(canvas(), canvas(shape()));
    expect(change).toBe('A #3b82f6 triangle (id "a1") was added at x=100, y=100, 140 wide and 120 high.');
  });

  it('describes a shape that was removed', () => {
    expect(describeChanges(canvas(shape()), canvas())).toEqual(['The #3b82f6 triangle (id "a1") was removed.']);
  });

  it('describes each kind of edit to a shape', () => {
    const edit = (after: Partial<Shape>) => describeChanges(canvas(shape()), canvas(shape(after)))[0];
    expect(edit({ x: 300, y: 20 })).toContain('moved from x=100, y=100 to x=300, y=20');
    expect(edit({ color: '#ef4444' })).toContain('recoloured from #3b82f6 to #ef4444');
    expect(edit({ width: 300 })).toContain('resized, and is now at x=100, y=100, 300 wide and 120 high');
    expect(edit({ kind: 'ellipse' })).toContain('turned from a triangle into a ellipse');
    expect(edit({ text: 'Hello' })).toContain('given the text "Hello"');
    expect(edit({ color: '#ef4444', x: 5 })).toMatch(/recoloured.*, and moved/);
  });

  it('does not count a change of stacking order alone', () => {
    expect(describeChanges(canvas(shape()), canvas(shape({ z: 9 })))).toEqual([]);
  });

  it('describes a line by its ends, and the background', () => {
    const line = shape({ id: 'l1', kind: 'line', x: 10, y: 20, width: 100, height: 50, flip: true });
    expect(describeChanges(canvas(), canvas(line))[0]).toContain('from x=10, y=70 to x=110, y=20');
    expect(describeChanges(canvas(), { ...canvas(), background: '#0f172a' })).toEqual([
      'The background was changed from #f8fafc to #0f172a.',
    ]);
  });

  it('caps a long list', () => {
    const many = Array.from({ length: 40 }, (_, index) => shape({ id: `s${index}` }));
    const changes = describeChanges(canvas(), canvas(...many));
    expect(changes).toHaveLength(26);
    expect(changes.at(-1)).toBe('And 15 more changes.');
  });
});

describe('summariseChanges', () => {
  it('says what the agent noticed, and whose change it was', () => {
    expect(summariseChanges(['A thing was added.'], ['Tess'])).toBe('Noticed a change by Tess: A thing was added.');
    expect(summariseChanges(['One.', 'Two.', 'Three.', 'Four.'], ['Tess', 'Pixel'])).toBe(
      'Noticed 4 changes by Tess and Pixel. One. Two. Three. …',
    );
    expect(summariseChanges(['One.'], [])).toBe('Noticed a change: One.');
  });

  it('leaves shape ids out of what people read', () => {
    const changes = describeChanges(canvas(), canvas(shape()));
    expect(changes[0]).toContain('(id "a1")');
    expect(summariseChanges(changes, ['Tess'])).toBe(
      'Noticed a change by Tess: A #3b82f6 triangle was added at x=100, y=100, 140 wide and 120 high.',
    );
  });
});

describe('an agent\'s standing goal', () => {
  it('asks the model to restate the job as a state of the canvas that later shapes can break', () => {
    const { system, prompt } = buildGoalPrompt({ name: 'Pixel', job: 'Order all shapes by size.', laterRequests: ['Biggest first'] });
    expect(system).toContain('You are Pixel');
    expect(system).toContain('"Order all shapes by size" means every shape, including ones added afterwards');
    expect(system).toContain('{"watch": true or false, "goal": "…"}');
    expect(prompt).toContain('Order all shapes by size.');
    expect(prompt).toContain('"Biggest first"');
  });

  it('reads the goal from the answer', () => {
    expect(parseGoal('{"watch": true, "goal": "Every shape is in a row."}', 'job')).toEqual({ watch: true, goal: 'Every shape is in a row.' });
    expect(parseGoal('Here you go:\n```json\n{"watch": false, "goal": "There is a house."}\n```', 'job')).toEqual({
      watch: false,
      goal: 'There is a house.',
    });
  });

  it('watches, with the job as the goal, when the answer cannot be read', () => {
    const fallback = { watch: true, goal: 'Order all shapes by size.' };
    expect(parseGoal('I will keep an eye on things.', fallback.goal)).toEqual(fallback);
    expect(parseGoal('{"watch": tru', fallback.goal)).toEqual(fallback);
    expect(parseGoal('{"goal": ""}', fallback.goal)).toEqual(fallback);
    // Only a clear false turns watching off.
    expect(parseGoal('{"watch": "no", "goal": "x"}', fallback.goal).watch).toBe(true);
  });
});

describe('checking the canvas against the goal', () => {
  const state = parseCanvas({ shape_a1: { kind: 'triangle', x: 1, y: 2, width: 30, height: 40, color: '#3b82f6', z: 1 } });

  it('gives the model its goal, what changed and the canvas, and asks about the state of the canvas', () => {
    const { system, prompt } = buildReactionDecisionPrompt({
      name: 'Pixel',
      goal: 'Every blue triangle is in the bottom left corner.',
      changes: ['A #3b82f6 triangle (id "a1") was added at x=1, y=2, 30 wide and 40 high.'],
      canvas: state,
    });
    expect(system).toContain('You are Pixel');
    expect(system).toContain('Check whether the canvas, as it is now, meets your goal');
    expect(system).toContain('DECISION: ACT');
    expect(prompt).toContain('Your standing goal: Every blue triangle is in the bottom left corner.');
    expect(prompt).toContain('was added at x=1, y=2');
    expect(prompt).toContain('"id":"a1"');
  });

  it('reads the decision from the last line, after the checking', () => {
    expect(parseReactionDecision('The new triangle is at the top.\nDECISION: ACT')).toEqual({ act: true, reason: 'The new triangle is at the top.' });
    expect(parseReactionDecision('All shapes are in the row.\n\nDECISION: IGNORE')).toMatchObject({ act: false });
    expect(parseReactionDecision('**DECISION: ignore**')).toMatchObject({ act: false });
    // If it changes its mind while checking, the last decision counts.
    expect(parseReactionDecision('DECISION: IGNORE\nWait, the circle is out of place.\nDECISION: ACT')).toMatchObject({ act: true });
  });

  it('still reads a one-line answer', () => {
    expect(parseReactionDecision('ACT: a blue triangle appeared')).toEqual({ act: true, reason: 'a blue triangle appeared' });
    expect(parseReactionDecision('IGNORE: it is a red square')).toEqual({ act: false, reason: 'it is a red square' });
  });

  it('acts when the answer has no clear decision, since the turn can still find nothing to do', () => {
    expect(parseReactionDecision('I am not sure what to make of this.')).toMatchObject({ act: true });
    expect(parseReactionDecision('')).toMatchObject({ act: true });
  });

  it('frames a change-triggered turn as the goal no longer being met, not as a message from a person', () => {
    const request = buildUserPrompt(
      {
        id: 'p',
        text: 'Noticed a change',
        target: { type: 'canvas' },
        user: CANVAS_OBSERVER,
        trigger: 'change',
        changes: ['A thing was added.'],
        goal: 'Every shape is in a row.',
      },
      state,
    );
    expect(request).toContain('This is not a message from a person');
    expect(request).toContain('Your standing goal: Every shape is in a row.');
    expect(request).toContain('- A thing was added.');
    expect(request).toContain('Make the whole canvas meet your goal again');
    expect(request).toContain('"id":"a1"');
    expect(request).not.toContain('asks about the whole canvas');
  });
});
