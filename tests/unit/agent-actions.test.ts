import { describe, expect, it } from 'vitest';
import {
  type ActionPlan,
  affectedShape,
  applyPlan,
  describeActivity,
  planToolCall,
  shapeEntries,
  targetShape,
} from '../../shared/agent-actions';
import { CANVAS_HEIGHT, CANVAS_WIDTH, type CanvasSnapshot, type Shape } from '../../shared/canvas';

const shape = (overrides: Partial<Shape> = {}): Shape => ({
  id: 'a1',
  kind: 'rectangle',
  x: 100,
  y: 100,
  width: 160,
  height: 100,
  color: '#3b82f6',
  text: '',
  z: 1,
  ...overrides,
});

const canvas = (...shapes: Shape[]): CanvasSnapshot => ({ background: '#f8fafc', shapes });
const context = { newShapeId: () => 'new1' };
const plan = (toolName: string, input: unknown, snapshot = canvas(shape())): ActionPlan =>
  planToolCall({ toolCallId: 'call-1', toolName, input }, snapshot, context);

describe('planToolCall', () => {
  it('changes a colour with one mapSet on the shape, and nothing else', () => {
    const result = plan('update_shape', { id: 'a1', color: '#EF4444' });
    expect(result).toMatchObject({
      type: 'ops',
      ops: [{ path: 'shape_a1', mapSet: { key: 'color', value: { string: '#ef4444' } } }],
    });
  });

  it('writes only the properties that change', () => {
    const result = plan('update_shape', { id: 'a1', x: 100, y: 250, color: '#3b82f6' });
    expect(result.type === 'ops' && result.ops).toEqual([{ path: 'shape_a1', mapSet: { key: 'y', value: { number: 250 } } }]);
  });

  it('keeps a moved or resized shape inside the canvas', () => {
    const result = plan('update_shape', { id: 'a1', x: 5000, y: -20, width: 400 });
    const after = applyPlan(canvas(shape()), result).shapes[0];
    expect(after).toMatchObject({ x: CANVAS_WIDTH - 400, y: 0, width: 400 });
  });

  it('brings a shape in front of the others', () => {
    const snapshot = canvas(shape({ id: 'a1', z: 1 }), shape({ id: 'b2', z: 7 }));
    const result = plan('update_shape', { id: 'a1', bringToFront: true }, snapshot);
    expect(result.type === 'ops' && result.ops).toEqual([{ path: 'shape_a1', mapSet: { key: 'z', value: { number: 8 } } }]);
  });

  it('tells the model which ids exist when it names a missing shape', () => {
    const result = plan('update_shape', { id: 'nope', color: '#ef4444' });
    expect(result).toEqual({ type: 'error', message: expect.stringContaining('a1') });
  });

  it('rejects a colour that is not hex, and a change that changes nothing', () => {
    expect(plan('update_shape', { id: 'a1', color: 'red' }).type).toBe('error');
    expect(plan('update_shape', { id: 'a1', color: '#3b82f6' }).type).toBe('error');
    expect(plan('set_background', { color: 'blue' }).type).toBe('error');
  });

  it('creates a shape with a new id, clamped to the canvas, in front of the others', () => {
    const result = plan('create_shape', { kind: 'ellipse', x: 1190, y: 790, width: 100, height: 60, color: '#22c55e', text: 'hi' });
    expect(result).toMatchObject({
      type: 'create',
      key: 'shape_new1',
      shape: { id: 'new1', kind: 'ellipse', x: CANVAS_WIDTH - 100, y: CANVAS_HEIGHT - 60, color: '#22c55e', text: 'hi', z: 2 },
    });
  });

  it('creates text, which needs its words', () => {
    const input = { kind: 'text', x: 100, y: 40, width: 300, height: 60, color: '#0f172a' };
    expect(plan('create_shape', { ...input, text: 'Team Plan' })).toMatchObject({
      type: 'create',
      shape: { kind: 'text', text: 'Team Plan', height: 60 },
      summary: 'Created text "Team Plan"',
    });
    expect(plan('create_shape', input).type).toBe('error');
    expect(plan('create_shape', { ...input, text: '   ' }).type).toBe('error');
  });

  it('draws a line between two points', () => {
    const result = plan('create_line', { x1: 300, y1: 100, x2: 100, y2: 200, color: '#0F172A' });
    expect(result).toMatchObject({
      type: 'create',
      key: 'shape_new1',
      shape: { kind: 'line', x: 100, y: 100, width: 200, height: 100, flip: true, color: '#0f172a', z: 2 },
      summary: 'Created line',
    });
    expect(result.type === 'create' && shapeEntries(result.shape).flip).toEqual({ data: { boolean: true } });
  });

  it('rejects a line with no length, a missing end or a bad colour', () => {
    expect(plan('create_line', { x1: 5, y1: 5, x2: 5, y2: 5, color: '#0f172a' }).type).toBe('error');
    expect(plan('create_line', { x1: 5, y1: 5, x2: 50, color: '#0f172a' }).type).toBe('error');
    expect(plan('create_line', { x1: 5, y1: 5, x2: 50, y2: 50, color: 'black' }).type).toBe('error');
  });

  it('draws lines only with create_line, and never turns a line into another shape', () => {
    expect(plan('create_shape', { kind: 'line', x: 0, y: 0, width: 50, height: 50, color: '#22c55e' })).toEqual({
      type: 'error',
      message: expect.stringContaining('create_line'),
    });
    const withLine = canvas(shape({ id: 'l1', kind: 'line', flip: true }));
    expect(plan('update_shape', { id: 'l1', kind: 'rectangle' }, withLine).type).toBe('error');
    expect(plan('update_shape', { id: 'a1', kind: 'line' }).type).toBe('error');
    // Moving and recolouring a line works like any other shape, and keeps its direction.
    const moved = plan('update_shape', { id: 'l1', x: 300, color: '#ef4444' }, withLine);
    expect(applyPlan(withLine, moved).shapes[0]).toMatchObject({ x: 300, color: '#ef4444', flip: true });
  });

  it('rejects a shape of an unknown kind', () => {
    expect(plan('create_shape', { kind: 'star', x: 0, y: 0, width: 50, height: 50, color: '#22c55e' }).type).toBe('error');
  });

  it('deletes a shape by removing its key from the channel object', () => {
    const result = plan('delete_shape', { id: 'a1' });
    expect(result.type === 'ops' && result.ops).toEqual([{ mapRemove: { key: 'shape_a1' } }]);
  });

  it('sets the background on the channel object', () => {
    const result = plan('set_background', { color: '#0F172A' });
    expect(result.type === 'ops' && result.ops).toEqual([{ mapSet: { key: 'background', value: { string: '#0f172a' } } }]);
  });

  it('rejects a tool it does not know and input that is not an object', () => {
    expect(plan('launch_rocket', {}).type).toBe('error');
    expect(plan('update_shape', null).type).toBe('error');
  });
});

describe('applyPlan', () => {
  it('reflects each kind of plan in the snapshot', () => {
    let snapshot = canvas(shape());
    snapshot = applyPlan(snapshot, plan('create_shape', { kind: 'note', x: 10, y: 10, width: 100, height: 100, color: '#eab308' }, snapshot));
    snapshot = applyPlan(snapshot, plan('update_shape', { id: 'a1', color: '#ef4444', kind: 'ellipse' }, snapshot));
    snapshot = applyPlan(snapshot, plan('set_background', { color: '#0f172a' }, snapshot));
    expect(snapshot.background).toBe('#0f172a');
    expect(snapshot.shapes.map((s) => [s.id, s.kind, s.color])).toEqual([
      ['a1', 'ellipse', '#ef4444'],
      ['new1', 'note', '#eab308'],
    ]);
    snapshot = applyPlan(snapshot, plan('delete_shape', { id: 'a1' }, snapshot));
    expect(snapshot.shapes.map((s) => s.id)).toEqual(['new1']);
  });

  it('leaves the snapshot alone for a plan that failed', () => {
    const snapshot = canvas(shape());
    expect(applyPlan(snapshot, { type: 'error', message: 'no' })).toBe(snapshot);
  });
});

describe('describeActivity', () => {
  const activity = (toolName: string, input: unknown, snapshot = canvas(shape())) => {
    const call = { toolCallId: 'call-1', toolName, input };
    return describeActivity(call, planToolCall(call, snapshot, context), snapshot);
  };

  it('says what the agent is doing, for the status under its sprite', () => {
    expect(activity('create_shape', { kind: 'ellipse', x: 0, y: 0, width: 50, height: 50, color: '#22c55e' })).toBe('Drawing an ellipse');
    expect(activity('create_shape', { kind: 'note', x: 0, y: 0, width: 50, height: 50, color: '#22c55e' })).toBe('Drawing a note');
    expect(activity('create_shape', { kind: 'text', x: 0, y: 0, width: 90, height: 40, color: '#22c55e', text: 'Hi' })).toBe('Writing text');
    expect(activity('create_line', { x1: 0, y1: 0, x2: 50, y2: 50, color: '#22c55e' })).toBe('Drawing a line');
    expect(activity('update_shape', { id: 'a1', color: '#ef4444' })).toBe('Recolouring the rectangle');
    expect(activity('update_shape', { id: 'a1', x: 300, y: 20 })).toBe('Moving the rectangle');
    expect(activity('update_shape', { id: 'a1', width: 300 })).toBe('Resizing the rectangle');
    expect(activity('update_shape', { id: 'a1', color: '#ef4444', text: 'Hi' })).toBe('Changing the rectangle');
    expect(activity('delete_shape', { id: 'a1' })).toBe('Deleting the rectangle');
    expect(activity('set_background', { color: '#0f172a' })).toBe('Painting the background');
  });

  it('says it is rethinking when the call cannot be applied', () => {
    expect(activity('delete_shape', { id: 'nope' })).toBe('Rethinking');
  });
});

describe('targetShape', () => {
  it('is the shape an agent walks to: the one it changes or deletes, or the one it is about to draw', () => {
    const before = canvas(shape());
    expect(targetShape(plan('update_shape', { id: 'a1', color: '#ef4444' }), before)).toMatchObject({ id: 'a1', x: 100 });
    expect(targetShape(plan('delete_shape', { id: 'a1' }), before)).toMatchObject({ id: 'a1' });
    const create = plan('create_shape', { kind: 'note', x: 10, y: 10, width: 100, height: 100, color: '#eab308' });
    expect(targetShape(create, before)).toMatchObject({ id: 'new1', kind: 'note' });
  });

  it('is nothing for the background or a call that cannot be applied', () => {
    const before = canvas(shape());
    expect(targetShape(plan('set_background', { color: '#0f172a' }), before)).toBeUndefined();
    expect(targetShape(plan('delete_shape', { id: 'nope' }), before)).toBeUndefined();
  });
});

describe('affectedShape', () => {
  it('is the shape after the change, so the model is shown the result of its own call', () => {
    const before = canvas(shape());
    const resize = plan('update_shape', { id: 'a1', width: 320, height: 200 }, before);
    expect(affectedShape(resize, applyPlan(before, resize))).toMatchObject({ id: 'a1', width: 320, height: 200 });

    const create = plan('create_shape', { kind: 'note', x: 10, y: 10, width: 100, height: 100, color: '#eab308' }, before);
    expect(affectedShape(create, applyPlan(before, create))).toMatchObject({ id: 'new1', kind: 'note' });
  });

  it('is nothing for a delete, a background change or a failed plan', () => {
    const before = canvas(shape());
    for (const result of [plan('delete_shape', { id: 'a1' }), plan('set_background', { color: '#0f172a' }), plan('delete_shape', { id: 'nope' })]) {
      expect(affectedShape(result, applyPlan(before, result))).toBeUndefined();
    }
  });
});

describe('shapeEntries', () => {
  it('types every property for a LiveObjects mapCreate', () => {
    expect(shapeEntries(shape({ text: 'hi' }))).toMatchObject({
      id: { data: { string: 'a1' } },
      x: { data: { number: 100 } },
      text: { data: { string: 'hi' } },
    });
  });
});
