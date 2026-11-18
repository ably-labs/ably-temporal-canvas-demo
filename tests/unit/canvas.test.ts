import { describe, expect, it } from 'vitest';
import { buildCanvasUpdate, buildSystemPrompt, buildUserPrompt, describeShapeForModel } from '../../shared/agent-prompt';
import {
  AGENT_SIZE,
  DEFAULT_BACKGROUND,
  estimateTextWidth,
  hasEditableText,
  lineEndpoints,
  lineFromEndpoints,
  nextZ,
  parseAgents,
  parseCanvas,
  readableTextColor,
  SHAPE_KINDS,
  snapLineAngle,
  standBeside,
  textFontSize,
} from '../../shared/canvas';
import {
  canvasIdFromName,
  channelNameFor,
  isValidCanvasId,
  agentWorkflowId,
  isValidAgentId,
  resolveCanvasId,
  spaceChannelNameFor,
  workflowIdForCanvas,
} from '../../shared/config';
import { validateNewAgent, validatePrompt } from '../../shared/protocol';

describe('parseCanvas', () => {
  it('reads shapes from the compact channel object, back to front', () => {
    const canvas = parseCanvas({
      background: '#0f172a',
      shape_b: { id: 'b', kind: 'ellipse', x: 5, y: 6, width: 70, height: 80, color: '#ef4444', text: 'hi', z: 2 },
      shape_a: { id: 'a', kind: 'note', x: 1, y: 2, width: 30, height: 40, color: '#22c55e', text: '', z: 1 },
      unrelated: 42,
    });
    expect(canvas.background).toBe('#0f172a');
    expect(canvas.shapes.map((shape) => shape.id)).toEqual(['a', 'b']);
    expect(canvas.shapes[1]).toMatchObject({ kind: 'ellipse', x: 5, width: 70, text: 'hi' });
  });

  it('tolerates an empty channel object and a half-written shape', () => {
    expect(parseCanvas(undefined)).toEqual({ background: DEFAULT_BACKGROUND, shapes: [] });
    const [shape] = parseCanvas({ shape_x: { color: 'not-a-colour', x: 'left' } }).shapes;
    expect(shape).toMatchObject({ id: 'x', kind: 'rectangle', x: 0, color: '#64748b' });
  });

  it('takes the shape id from the key, not from the value', () => {
    expect(parseCanvas({ shape_real: { id: 'spoofed' } }).shapes[0].id).toBe('real');
  });
});

describe('canvas helpers', () => {
  it('stacks a new shape above the highest one', () => {
    expect(nextZ([])).toBe(1);
    expect(nextZ(parseCanvas({ shape_a: { z: 4 }, shape_b: { z: 9 } }).shapes)).toBe(10);
  });

  it('picks a text colour that reads on the fill', () => {
    expect(readableTextColor('#0f172a')).toBe('#ffffff');
    expect(readableTextColor('#eab308')).toBe('#0f172a');
  });
});

describe('text shapes', () => {
  it('reads a text shape from the channel object like any other kind', () => {
    const [shape] = parseCanvas({ shape_t1: { kind: 'text', x: 1, y: 2, width: 200, height: 50, color: '#0f172a', text: 'Hi' } }).shapes;
    expect(shape).toMatchObject({ kind: 'text', text: 'Hi', height: 50 });
  });

  it('sizes the font from the height, within limits', () => {
    expect(textFontSize(50)).toBe(30);
    expect(textFontSize(100)).toBe(60);
    expect(textFontSize(2)).toBe(8);
    expect(textFontSize(5000)).toBe(400);
  });

  it('estimates a wider box for longer text and bigger fonts', () => {
    expect(estimateTextWidth('Team Plan', 30)).toBeGreaterThan(estimateTextWidth('Team', 30));
    expect(estimateTextWidth('Team', 60)).toBeGreaterThan(estimateTextWidth('Team', 30));
    expect(estimateTextWidth('', 30)).toBeGreaterThan(0);
  });

  it('lets people edit the words of text and notes only', () => {
    expect(SHAPE_KINDS.filter(hasEditableText)).toEqual(['note', 'text']);
    expect(SHAPE_KINDS).toContain('line');
  });
});

describe('lines', () => {
  it('stores a line as a box and a direction, and gives back the same two ends', () => {
    const down = lineFromEndpoints({ x: 100, y: 100 }, { x: 300, y: 200 });
    expect(down).toEqual({ x: 100, y: 100, width: 200, height: 100, flip: false });
    expect(lineEndpoints(down)).toEqual([{ x: 100, y: 100 }, { x: 300, y: 200 }]);

    const up = lineFromEndpoints({ x: 100, y: 200 }, { x: 300, y: 100 });
    expect(up).toEqual({ x: 100, y: 100, width: 200, height: 100, flip: true });
    expect(lineEndpoints(up)).toEqual([{ x: 100, y: 200 }, { x: 300, y: 100 }]);
  });

  it('does not depend on which end comes first', () => {
    expect(lineFromEndpoints({ x: 300, y: 100 }, { x: 100, y: 200 })).toEqual(lineFromEndpoints({ x: 100, y: 200 }, { x: 300, y: 100 }));
  });

  it('keeps horizontal and vertical lines, as boxes 1 unit thick', () => {
    expect(lineFromEndpoints({ x: 100, y: 50 }, { x: 400, y: 50 })).toEqual({ x: 100, y: 50, width: 300, height: 1, flip: false });
    expect(lineFromEndpoints({ x: 70, y: 500 }, { x: 70, y: 100 })).toEqual({ x: 70, y: 100, width: 1, height: 400, flip: false });
  });

  it('keeps a line inside the canvas', () => {
    const line = lineFromEndpoints({ x: -50, y: 900 }, { x: 5000, y: 900 });
    expect(line.x).toBe(0);
    expect(line.x + line.width).toBeLessThanOrEqual(1200);
    expect(line.y + line.height).toBeLessThanOrEqual(800);
  });

  it('reads the direction back from the channel object, for lines only', () => {
    const { shapes } = parseCanvas({
      shape_l1: { kind: 'line', x: 1, y: 2, width: 30, height: 40, color: '#0f172a', flip: true },
      shape_l2: { kind: 'line', x: 1, y: 2, width: 30, height: 40, color: '#0f172a' },
      shape_r1: { kind: 'rectangle', x: 1, y: 2, width: 30, height: 40, color: '#0f172a', flip: true },
    });
    expect(shapes.map((shape) => shape.flip)).toEqual([true, false, undefined]);
  });

  it('snaps to the nearest 45 degrees and keeps the length', () => {
    const flat = snapLineAngle({ x: 100, y: 100 }, { x: 300, y: 110 });
    expect(flat.y).toBeCloseTo(100);
    expect(flat.x).toBeCloseTo(100 + Math.hypot(200, 10));
    const diagonal = snapLineAngle({ x: 0, y: 0 }, { x: 100, y: 80 });
    expect(diagonal.x).toBeCloseTo(diagonal.y);
    expect(snapLineAngle({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({ x: 5, y: 5 });
  });

  it('shows the model a line by its two ends', () => {
    const [line] = parseCanvas({ shape_l1: { kind: 'line', x: 100, y: 100, width: 200, height: 100, color: '#0f172a', flip: true, z: 3 } }).shapes;
    expect(describeShapeForModel(line)).toEqual({
      id: 'l1',
      kind: 'line',
      from: { x: 100, y: 200 },
      to: { x: 300, y: 100 },
      color: '#0f172a',
      z: 3,
    });
  });
});

describe('agents on the canvas', () => {
  const root = {
    shape_a: { kind: 'rectangle', x: 1, y: 2, width: 30, height: 40, color: '#22c55e' },
    agent_b2: {
      name: 'Dot',
      x: 300,
      y: 200,
      color: '#ef4444',
      status: 'working',
      statusText: 'Drawing a circle',
      goal: 'Circles stay red.',
      model: 'anthropic/claude-haiku-5.5',
    },
    agent_a1: { name: 'Pixel', x: 9000, y: -5, color: 'nope', status: 'dancing' },
  };

  it('reads agents from the channel object, beside the shapes, in a stable order', () => {
    expect(parseAgents(root)).toEqual([
      { id: 'a1', name: 'Pixel', x: 1200, y: 0, color: '#8b5cf6', status: 'idle', statusText: '', goal: '', model: '' },
      { id: 'b2', name: 'Dot', x: 300, y: 200, color: '#ef4444', status: 'working', statusText: 'Drawing a circle', goal: 'Circles stay red.', model: 'anthropic/claude-haiku-5.5' },
    ]);
    expect(parseAgents(undefined)).toEqual([]);
  });

  it('keeps agents out of the shapes', () => {
    expect(parseCanvas(root).shapes.map((shape) => shape.id)).toEqual(['a']);
  });

  it('stands an agent to the left of the shape it works on, level with its middle', () => {
    expect(standBeside({ x: 600, y: 400, width: 200, height: 100 })).toEqual({ x: 600 - AGENT_SIZE / 2 - 10, y: 450 });
  });

  it('stands on the right when there is no room on the left, and stays inside the canvas', () => {
    expect(standBeside({ x: 5, y: 400, width: 200, height: 100 })).toEqual({ x: 205 + AGENT_SIZE / 2 + 10, y: 450 });
    const fullWidth = standBeside({ x: 0, y: 780, width: 1200, height: 20 });
    expect(fullWidth.x).toBeGreaterThanOrEqual(AGENT_SIZE / 2);
    expect(fullWidth.y).toBeLessThan(800 - AGENT_SIZE / 2);
  });

  it('names an agent\'s workflow, and so its channel, after the canvas and the agent', () => {
    expect(agentWorkflowId('team-board', 'ab12cd34ef')).toBe('agent-team-board-ab12cd34ef');
    expect(channelNameFor('ai:{workflowId}', agentWorkflowId('main', 'ab12cd34ef'))).toBe('ai:agent-main-ab12cd34ef');
    for (const bad of ['', 'short', 'Has-Caps1', 'with space1', 'x'.repeat(17)]) expect(isValidAgentId(bad)).toBe(false);
    expect(() => agentWorkflowId('main', 'bad id')).toThrow();
  });

  it('validates a new agent', () => {
    const agent = { id: 'ab12cd34ef', name: '  Pixel  ', x: 10.4, y: 20.6, color: '#EF4444' };
    expect(validateNewAgent(agent)).toEqual({ id: 'ab12cd34ef', name: 'Pixel', x: 10, y: 21, color: '#ef4444' });
    for (const bad of [{ ...agent, id: 'no' }, { ...agent, name: ' ' }, { ...agent, x: NaN }, { ...agent, color: 'red' }, undefined]) {
      expect(() => validateNewAgent(bad)).toThrow();
    }
  });
});

describe('naming', () => {
  it('maps a canvas to its workflow and channel', () => {
    expect(workflowIdForCanvas('main')).toBe('canvas-main');
    expect(channelNameFor('ai:{workflowId}', 'canvas-main')).toBe('ai:canvas-main');
    expect(channelNameFor(undefined, 'canvas-main')).toBe('ai:canvas-main');
    expect(spaceChannelNameFor('ai:canvas-main')).toBe('ai:canvas-main::$space');
  });

  it('rejects a template with no workflow id, and unsafe canvas ids', () => {
    expect(() => channelNameFor('ai:fixed', 'canvas-main')).toThrow(/workflowId/);
    expect(isValidCanvasId('team-1')).toBe(true);
    for (const bad of ['', 'Has Space', 'a:b', '../x', 'x'.repeat(41), 7]) expect(isValidCanvasId(bad)).toBe(false);
    expect(() => workflowIdForCanvas('a:b')).toThrow();
  });
});

describe('choosing the canvas', () => {
  it('turns a typed name into an id', () => {
    expect(canvasIdFromName('team-board')).toBe('team-board');
    expect(canvasIdFromName('  Team Board! ')).toBe('team-board');
    expect(canvasIdFromName('Q3: Plan/Review')).toBe('q3-plan-review');
    expect(canvasIdFromName('x'.repeat(60))).toBe('x'.repeat(40));
    expect(canvasIdFromName(`${'x'.repeat(39)} y`)).toBe('x'.repeat(39));
  });

  it('has no id for a name with nothing usable in it', () => {
    for (const empty of [undefined, null, '', '   ', '!!!', '日本']) expect(canvasIdFromName(empty)).toBeUndefined();
  });

  it('prefers the URL, then the environment, then "main"', () => {
    expect(resolveCanvasId('From Url', 'from-env')).toBe('from-url');
    expect(resolveCanvasId(null, 'From Env')).toBe('from-env');
    expect(resolveCanvasId('???', 'from-env')).toBe('from-env');
    expect(resolveCanvasId(null, '')).toBe('main');
    expect(resolveCanvasId(undefined, undefined)).toBe('main');
  });

  it('derives the channel name from the chosen canvas', () => {
    const canvasId = resolveCanvasId('Team Board', undefined);
    expect(channelNameFor('ai:{workflowId}', workflowIdForCanvas(canvasId))).toBe('ai:canvas-team-board');
  });
});

describe('validatePrompt', () => {
  const base = { id: 'abcdef12-3456', text: '  make it red  ', user: { clientId: 'user-abc123', name: 'Tess' } };

  it('trims the text and normalises the target', () => {
    expect(validatePrompt({ ...base, target: { type: 'point', x: 10.6, y: 20.2 } })).toMatchObject({
      text: 'make it red',
      target: { type: 'point', x: 11, y: 20 },
    });
    // One shape, as older clients sent it, becomes a selection of one.
    expect(validatePrompt({ ...base, target: { type: 'shape', shapeId: 'a1', extra: true } }).target).toEqual({
      type: 'shapes',
      shapeIds: ['a1'],
    });
    expect(validatePrompt({ ...base, target: { type: 'shapes', shapeIds: ['a1', 'b2', 'a1', 7] } }).target).toEqual({
      type: 'shapes',
      shapeIds: ['a1', 'b2'],
    });
    expect(validatePrompt({ ...base, target: { type: 'shapes', shapeIds: [] } }).target).toEqual({ type: 'canvas' });
    expect(validatePrompt({ ...base, target: { type: 'nonsense' } }).target).toEqual({ type: 'canvas' });
  });

  it('rejects a prompt with no text, no user or a bad id', () => {
    expect(() => validatePrompt({ ...base, text: '   ' })).toThrow();
    expect(() => validatePrompt({ ...base, text: 'x'.repeat(1001) })).toThrow();
    expect(() => validatePrompt({ ...base, user: undefined })).toThrow();
    expect(() => validatePrompt({ ...base, id: 'no spaces allowed' })).toThrow();
    expect(() => validatePrompt(undefined)).toThrow();
  });
});

describe('agent prompts', () => {
  const canvas = parseCanvas({ shape_a1: { kind: 'ellipse', x: 1, y: 2, width: 30, height: 40, color: '#ef4444', z: 1 } });
  const user = { clientId: 'user-abc123', name: 'Tess' };
  const ask = (target: Parameters<typeof buildUserPrompt>[0]['target']) =>
    buildUserPrompt({ id: 'p', text: 'make it blue', user, target }, canvas);

  it('keeps the canvas out of the system prompt, which holds instructions only', () => {
    const system = buildSystemPrompt(['Tess', 'Omar']);
    expect(system).not.toContain('a1');
    expect(system).not.toContain('#ef4444"');
    expect(system).toContain('Never repeat or redo a change');
    expect(system).toContain('Tess, Omar');
    expect(buildSystemPrompt([])).not.toContain('People on the canvas');
  });

  it('gives the request with the canvas as it is before any change', () => {
    const request = ask({ type: 'canvas' });
    expect(request).toContain('before you make any change');
    expect(request).toContain('"id":"a1"');
    expect(request).toContain('"width":30');
    expect(request.indexOf('"id":"a1"')).toBeLessThan(request.indexOf('make it blue'));
  });

  it('says what the user selected or pointed at', () => {
    expect(ask({ type: 'shapes', shapeIds: ['a1'] })).toContain('selected the shape with id "a1" (a #ef4444 ellipse)');
    expect(ask({ type: 'shape', shapeId: 'a1' })).toContain('id "a1" (a #ef4444 ellipse)');
    expect(ask({ type: 'shapes', shapeIds: ['gone'] })).toContain('since been deleted');
    expect(ask({ type: 'point', x: 40, y: 50 })).toContain('x=40, y=50');
    expect(ask({ type: 'canvas' })).toContain('whole canvas');
  });

  it('lists every selected shape, and says the request is about all of them', () => {
    const two = parseCanvas({
      shape_a1: { kind: 'ellipse', x: 1, y: 2, width: 30, height: 40, color: '#ef4444', z: 1 },
      shape_b2: { kind: 'rectangle', x: 5, y: 6, width: 30, height: 40, color: '#22c55e', z: 2 },
    });
    const request = buildUserPrompt({ id: 'p', text: 'align them', user, target: { type: 'shapes', shapeIds: ['a1', 'b2', 'gone'] } }, two);
    expect(request).toContain('selected 2 shapes');
    expect(request).toContain('"a1" (a #ef4444 ellipse), "b2" (a #22c55e rectangle)');
    expect(request).toContain('1 more has since been deleted');
    expect(request).toContain('about all of them');
  });

  it('tells an agent on the canvas who it is and that its first message is its job', () => {
    const system = buildSystemPrompt([], { name: 'Pixel', embodied: true });
    expect(system).toContain('You are Pixel');
    expect(system).toContain('first message of this conversation is the job');
    expect(buildSystemPrompt([])).toContain('You are Canvas Agent');
    expect(buildSystemPrompt([])).not.toContain('first message of this conversation');
  });

  it('labels the canvas after tool calls as already including the agent\'s own changes', () => {
    const update = buildCanvasUpdate(canvas, 3);
    expect(update).toContain('already includes the 3 changes you just made');
    expect(update).toContain('Do not repeat a change');
    expect(update).toContain('"id":"a1"');
    expect(buildCanvasUpdate(canvas, 1)).toContain('the 1 change you just made');
  });
});
