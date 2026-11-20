import { describe, expect, it } from 'vitest';
import { buildCanvasUpdate, buildSystemPrompt, buildUserPrompt } from '../../shared/agent-prompt';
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
  it('says what the agent noticed', () => {
    expect(summariseChanges(['A thing was added.'])).toBe('Noticed a change: A thing was added.');
    expect(summariseChanges(['One.', 'Two.', 'Three.', 'Four.'])).toBe('Noticed 4 changes. One. Two. Three. …');
  });

  it('leaves shape ids out of what people read', () => {
    const changes = describeChanges(canvas(), canvas(shape()));
    expect(changes[0]).toContain('(id "a1")');
    expect(summariseChanges(changes)).toBe('Noticed a change: A #3b82f6 triangle was added at x=100, y=100, 140 wide and 120 high.');
  });
});

describe('what an agent on the canvas goes by', () => {
  const state = parseCanvas({ shape_a1: { kind: 'triangle', x: 1, y: 2, width: 30, height: 40, color: '#3b82f6', z: 1 } });
  const user = { clientId: 'user-abc123', name: 'Tess' };
  const pixel = { name: 'Pixel', embodied: true, job: 'Whenever you find a blue triangle, hoard it in the bottom left corner.' };

  it('puts the job in the system prompt, where it stays in view however long the chat gets', () => {
    const system = buildSystemPrompt([], pixel);
    expect(system).toContain('You are Pixel');
    expect(system).toContain('Your job, as it was given to you when you were added to the canvas: Whenever you find a blue triangle');
  });

  it('leaves it to the agent what a change to the canvas asks of it', () => {
    const system = buildSystemPrompt([], pixel);
    expect(system).toContain('You are told each time the canvas changes');
    expect(system).toContain('Many changes ask nothing of you');
    expect(system).toContain('This conversation is all you remember');
    // The canvas's own agent is only ever asked by people.
    expect(buildSystemPrompt([])).not.toContain('You are told each time the canvas changes');
  });

  it('tells every agent on the canvas to look before it acts', () => {
    expect(buildSystemPrompt([], pixel)).toContain('Look before you act');
  });

  it('frames a turn on a change as the canvas having changed, not as a message from a person', () => {
    const request = buildUserPrompt(
      {
        id: 'p',
        text: 'Noticed a change',
        target: { type: 'canvas' },
        user: CANVAS_OBSERVER,
        trigger: 'change',
        changes: ['A thing was added.'],
      },
      state,
    );
    expect(request).toContain('This is not a message from a person');
    expect(request).toContain('- A thing was added.');
    expect(request).toContain('"id":"a1"');
    expect(request).toContain('Decide what this asks of you, going by your job and by this conversation.');
    expect(request).toContain('If it asks nothing, say so in one short sentence and call no tools.');
    expect(request).not.toContain('asks about the whole canvas');
  });

  it('says where a new agent was put without making that the place to work', () => {
    const request = buildUserPrompt({ id: 'p', text: 'Play tic-tac-toe with me.', target: { type: 'point', x: 120, y: 120 }, user }, state);
    expect(request).toContain('Tess has just added you to the canvas, and put you at x=120, y=120.');
    expect(request).toContain('It does not say where to work');
    expect(request).toContain('Tess gave you this job:');
  });

  it('tells an agent that changed nothing in a step that it made no change to the canvas', () => {
    expect(buildCanvasUpdate(state, 0)).toContain('You made no change to it just now');
    expect(buildCanvasUpdate(state, 2)).toContain('already includes the 2 changes you just made');
  });
});
