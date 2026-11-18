import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AGENT_SIZE,
  type AgentActor,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  clamp,
  hasEditableText,
  lineEndpoints,
  lineFromEndpoints,
  type Point,
  type Shape,
  snapLineAngle,
  textFontSize,
} from '../../shared/canvas';
import { type CanvasApi, DEFAULT_SHAPE_SIZE } from '../hooks/useCanvas';
import type { Identity } from '../lib/identity';
import type { AgentSuggestion } from '../../shared/suggestions';
import { useAgentSuggestions } from '../hooks/useAgentSuggestions';
import { suggestAgentName } from '../lib/agents';
import { measureTextWidth } from '../lib/measure-text';
import { boundsBetween, clampGroupDelta, shapesInBounds, toggleSelected } from '../lib/selection';
import { AgentCreator } from './AgentCreator';
import { AgentSprite } from './AgentSprite';
import { type Bounds, type Corner, cornerPoint, CORNERS, isCorner, resizeFromCorner } from '../lib/resize';
import { TOUCH_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { CursorLayer, useLiveCursors } from './Cursors';
import { ShapeView } from './ShapeView';
import { TextEditor } from './TextEditor';
import { type DrawnKind, isDrawTool, type Tool, Toolbar, toolForKey } from './Toolbar';

interface Props {
  api: CanvasApi;
  identity: Identity;
  /** The agent whose chat is open, if any. Its sprite is ringed. */
  activeAgentId: string | null;
  /** A sprite was pressed: open that agent's chat. */
  onOpenAgent(agentId: string): void;
  /** The Ask AI tool was used: put an agent at `point`, with `job` as the first message to it. */
  onAddAgent(agent: { name: string; x: number; y: number; model: string }, job: string): void;
  /** Suggests agents that suit the canvas as it is, for the form that adds an agent. */
  onSuggestAgents(signal: AbortSignal): Promise<AgentSuggestion[]>;
  /** The selected shapes changed. A message to an agent refers to them. */
  onSelectionChange(shapeIds: string[]): void;
}

/** The selected shapes being moved together with the select tool. */
interface Drag {
  /** Where the pointer went down, in canvas units. */
  origin: Point;
  /** Where each selected shape was then. */
  starts: Record<string, Point>;
  /** How far the shapes have moved since. */
  delta: Point;
  moved: boolean;
}

/** An agent's sprite being moved. A press that does not move opens the agent's chat instead. */
interface AgentDrag {
  agentId: string;
  origin: Point;
  start: Point;
  position: Point;
  moved: boolean;
}

/** A selection rectangle being dragged out over the empty canvas. */
interface Marquee {
  start: Point;
  end: Point;
  /** The selection to add to, when Shift is held. */
  base: string[];
}

/** A shape being resized by one of its corners with the select tool. */
interface Resize {
  shapeId: string;
  corner: Corner;
  /** The shape's bounds when the drag began. The corner opposite `corner` stays where it was. */
  start: Bounds;
  /** For a line, `flip` changes when the dragged end crosses the other one. */
  bounds: Bounds & { flip?: boolean };
  /** Lines only: the end that is not being dragged. */
  fixedEnd?: Point;
}

/** A shape being drawn with a shape tool: the pointer went down at `start` and is now at `end`. */
interface Draft {
  kind: DrawnKind;
  start: { x: number; y: number };
  end: { x: number; y: number };
}

const DRAG_THRESHOLD = 3;
const DOUBLE_PRESS_MS = 400;
/** The size of a resize handle, in screen pixels. A finger needs a bigger one than a mouse. */
const HANDLE_SIZE = 10;
const TOUCH_HANDLE_SIZE = 22;
const HANDLE_CURSOR: Record<Corner, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
const WRITE_INTERVAL_MS = 40;
/** A press that moves less than this places a shape of the default size instead of drawing one. */
const MIN_DRAWN_SIZE = 12;

const AI_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#8b5cf6" stroke="#fff" stroke-width="1.2" d="M12 2l1.9 5.6a3 3 0 0 0 1.9 1.9L21.4 11.4a.6.6 0 0 1 0 1.2l-5.6 1.9a3 3 0 0 0-1.9 1.9L12 22l-1.9-5.6a3 3 0 0 0-1.9-1.9l-5.6-1.9a.6.6 0 0 1 0-1.2l5.6-1.9a3 3 0 0 0 1.9-1.9L12 2z"/></svg>',
)}") 12 12, pointer`;

/** The corners that carry a handle: all four, or for a line the two it runs between. */
function handleCorners(shape: Shape): readonly Corner[] {
  if (shape.kind !== 'line') return CORNERS;
  return shape.flip ? ['sw', 'ne'] : ['nw', 'se'];
}

/** The rectangle a draft covers, kept inside the canvas. */
function draftBounds(draft: Draft): Pick<Shape, 'x' | 'y' | 'width' | 'height' | 'flip'> {
  if (draft.kind === 'line') return lineFromEndpoints(draft.start, draft.end);
  const x = Math.round(Math.min(draft.start.x, draft.end.x));
  const y = Math.round(Math.min(draft.start.y, draft.end.y));
  return {
    x,
    y,
    width: Math.round(Math.abs(draft.end.x - draft.start.x)),
    height: Math.round(Math.abs(draft.end.y - draft.start.y)),
  };
}

export function Canvas({ api, identity, activeAgentId, onOpenAgent, onAddAgent, onSuggestAgents, onSelectionChange }: Props) {
  const { canvas, agents, ready, addShape, updateShape, updateShapes, removeShape, removeShapes, moveAgent } = api;
  const svgRef = useRef<SVGSVGElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [tool, setTool] = useState<Tool>('select');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [agentDrag, setAgentDrag] = useState<AgentDrag | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  /** The text shape or note whose words are being edited in place. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Where the Ask AI tool was clicked: a new agent is being set up there. */
  const [newAgentAt, setNewAgentAt] = useState<Point | null>(null);

  // Suggestions for a new agent are made as soon as the Ask AI tool is chosen, before the click
  // that opens the form, and again when the shapes, the background or the agents' names change.
  const suggestionKey = useMemo(
    () => JSON.stringify([canvas, agents.map((agent) => agent.name)]),
    [canvas, agents],
  );
  const agentSuggestions = useAgentSuggestions(tool === 'ai' || newAgentAt !== null, suggestionKey, onSuggestAgents);
  const [newAgentName, setNewAgentName] = useState('');
  const [newShapeColor, setNewShapeColor] = useState(identity.color);
  /** Names this browser has given to agents, including one LiveObjects has not echoed back yet. */
  const usedAgentNames = useRef<string[]>([]);
  const lastWrite = useRef(0);
  /** The last press on a shape, to tell a double press from two single ones. */
  const lastPress = useRef({ shapeId: '', at: 0 });
  const { cursors, setCursor } = useLiveCursors(identity);
  const touch = useMediaQuery(TOUCH_QUERY);

  // The frame keeps the canvas's aspect ratio, so one scale maps canvas units to pixels.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(() => setScale(frame.clientWidth / CANVAS_WIDTH));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const toCanvas = useCallback((event: { clientX: number; clientY: number }) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH, 0, CANVAS_WIDTH),
      y: clamp(((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT, 0, CANVAS_HEIGHT),
    };
  }, []);

  const findShape = (id: string | null | undefined) => (id ? canvas.shapes.find((shape) => shape.id === id) : undefined);
  const selectedShapes = canvas.shapes.filter((shape) => selectedIds.includes(shape.id));
  /** The one selected shape, when exactly one is selected: it gets the resize handles. */
  const singleShape = selectedShapes.length === 1 && selectedIds.length === 1 ? selectedShapes[0] : undefined;
  const editingShape = findShape(editingId);

  // Tell the workspace what is selected, so a message to an agent can refer to it.
  useEffect(() => {
    onSelectionChange(tool === 'select' ? selectedIds : []);
  }, [selectedIds, tool, onSelectionChange]);

  /** Ends in-place editing. Text with no words is removed, since nobody could see or select it. */
  const finishEditing = () => {
    if (editingShape?.kind === 'text' && !editingShape.text.trim()) {
      removeShape(editingShape.id);
      setSelectedIds((ids) => ids.filter((id) => id !== editingShape.id));
    }
    setEditingId(null);
  };

  const editText = (shape: Shape, text: string) => {
    // A text shape is as wide as its words, so its selection box and handles fit it.
    if (shape.kind === 'text') updateShape(shape.id, { text, width: measureTextWidth(text, textFontSize(shape.height)) });
    else updateShape(shape.id, { text });
  };

  const chooseTool = useCallback((next: Tool) => {
    setTool(next);
    setDraft(null);
    setDrag(null);
    setMarquee(null);
    setResize(null);
    setEditingId(null);
    setNewAgentAt(null);
    if (next !== 'select') setSelectedIds([]);
  }, []);

  // Drop shapes from the selection when someone else, or an agent, deletes them. A shape this
  // client has just added is selected before LiveObjects echoes it back, so wait until it was seen.
  const seenSelected = useRef(new Set<string>());
  useEffect(() => {
    const present = new Set(canvas.shapes.map((shape) => shape.id));
    for (const id of selectedIds) if (present.has(id)) seenSelected.current.add(id);
    const gone = selectedIds.filter((id) => !present.has(id) && seenSelected.current.has(id));
    if (gone.length > 0) setSelectedIds((ids) => ids.filter((id) => !gone.includes(id)));
  }, [selectedIds, canvas.shapes]);

  const deleteSelected = useCallback(() => {
    removeShapes(selectedIds);
    setSelectedIds([]);
    setEditingId(null);
  }, [selectedIds, removeShape]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && tool === 'select') {
        event.preventDefault();
        setSelectedIds(canvas.shapes.map((shape) => shape.id));
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (newAgentAt) setNewAgentAt(null);
        else if (tool !== 'select') chooseTool('select');
        else setSelectedIds([]);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds.length > 0) {
        deleteSelected();
        return;
      }
      const shortcut = toolForKey(event.key);
      if (shortcut) chooseTool(shortcut);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tool, newAgentAt, selectedIds, canvas.shapes, chooseTool, deleteSelected]);

  const attributeAt = (event: ReactPointerEvent, attribute: string): string | null =>
    (event.target as Element).closest(`[${attribute}]`)?.getAttribute(attribute) ?? null;

  const capturePointer = (event: ReactPointerEvent) => {
    try {
      // Keep receiving the gesture when the pointer leaves the canvas.
      svgRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone, for example after a synthetic click.
    }
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const point = toCanvas(event);

    // An agent's sprite takes the press whatever the tool: a click opens its chat, a drag moves it.
    const agent = agents.find((candidate) => candidate.id === attributeAt(event, 'data-agent-id'));
    if (agent) {
      capturePointer(event);
      setAgentDrag({ agentId: agent.id, origin: point, start: { x: agent.x, y: agent.y }, position: { x: agent.x, y: agent.y }, moved: false });
      return;
    }

    if (tool === 'ai') {
      // The agent stands where you clicked. The click must not take focus from the popover.
      event.preventDefault();
      const half = AGENT_SIZE / 2;
      setNewAgentName(suggestAgentName([...agents.map((existing) => existing.name), ...usedAgentNames.current]));
      setNewAgentAt({
        x: Math.round(clamp(point.x, half, CANVAS_WIDTH - half)),
        y: Math.round(clamp(point.y, half, CANVAS_HEIGHT - half - 34)),
      });
      return;
    }
    if (tool === 'text') {
      // Text is placed with a click, and edited at once. The click must not take focus from the editor.
      event.preventDefault();
      const size = DEFAULT_SHAPE_SIZE.text;
      const id = addShape({
        kind: 'text',
        ...size,
        x: Math.round(clamp(point.x, 0, CANVAS_WIDTH - size.width)),
        y: Math.round(clamp(point.y - size.height / 2, 0, CANVAS_HEIGHT - size.height)),
        color: newShapeColor,
        text: '',
      });
      setTool('select');
      setSelectedIds([id]);
      setEditingId(id);
      return;
    }
    capturePointer(event);
    if (isDrawTool(tool)) {
      setDraft({ kind: tool, start: point, end: point });
      return;
    }

    const corner = attributeAt(event, 'data-handle');
    if (isCorner(corner) && singleShape) {
      const { x, y, width, height, flip } = singleShape;
      // A line's handles are its two ends: the one that was not pressed stays where it is.
      const fixedEnd =
        singleShape.kind === 'line'
          ? lineEndpoints(singleShape).find((end) => end.x !== cornerPoint(singleShape, corner).x)
          : undefined;
      setResize({
        shapeId: singleShape.id,
        corner,
        start: { x, y, width, height },
        bounds: { x, y, width, height, ...(singleShape.kind === 'line' ? { flip } : {}) },
        fixedEnd,
      });
      return;
    }

    const shape = findShape(attributeAt(event, 'data-shape-id'));
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    if (!shape) {
      // Dragging over the empty canvas selects what the rectangle touches. A plain click clears.
      const base = additive ? selectedIds : [];
      setSelectedIds(base);
      setMarquee({ start: point, end: point, base });
      return;
    }
    if (additive) {
      // Shift-click adds a shape to the selection, or takes it out.
      setSelectedIds(toggleSelected(selectedIds, shape.id));
      return;
    }

    // Pressing a text shape or a note twice edits its words. Pointer events are used rather than
    // `dblclick`, so it also works for touch and pen.
    const now = performance.now();
    const doublePress = lastPress.current.shapeId === shape.id && now - lastPress.current.at < DOUBLE_PRESS_MS;
    lastPress.current = { shapeId: shape.id, at: now };
    if (doublePress && hasEditableText(shape.kind)) {
      // Without this, the press moves focus away from the editor as soon as it opens.
      event.preventDefault();
      setSelectedIds([shape.id]);
      setEditingId(shape.id);
      return;
    }

    // Pressing a shape that is already selected keeps the selection, so the whole group moves.
    const moving = selectedIds.includes(shape.id) ? selectedShapes : [shape];
    setSelectedIds(moving.map((moved) => moved.id));
    setDrag({
      origin: point,
      starts: Object.fromEntries(moving.map((moved) => [moved.id, { x: moved.x, y: moved.y }])),
      delta: { x: 0, y: 0 },
      moved: false,
    });
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const point = toCanvas(event);
    setCursor(point);
    const writeNow = () => {
      // Share the gesture while it happens, at a rate that keeps the channel quiet.
      if (performance.now() - lastWrite.current <= WRITE_INTERVAL_MS) return false;
      lastWrite.current = performance.now();
      return true;
    };

    if (agentDrag) {
      const half = AGENT_SIZE / 2;
      const position = {
        x: Math.round(clamp(agentDrag.start.x + point.x - agentDrag.origin.x, half, CANVAS_WIDTH - half)),
        y: Math.round(clamp(agentDrag.start.y + point.y - agentDrag.origin.y, half, CANVAS_HEIGHT - half)),
      };
      const moved = agentDrag.moved || Math.hypot(point.x - agentDrag.origin.x, point.y - agentDrag.origin.y) > DRAG_THRESHOLD;
      setAgentDrag({ ...agentDrag, position, moved });
      if (moved && writeNow()) moveAgent(agentDrag.agentId, position);
      return;
    }
    // Shift snaps a line to the nearest 45 degrees.
    if (draft) return setDraft({ ...draft, end: draft.kind === 'line' && event.shiftKey ? snapLineAngle(draft.start, point) : point });
    if (marquee) {
      const next = { ...marquee, end: point };
      setMarquee(next);
      const touched = shapesInBounds(canvas.shapes, boundsBetween(next.start, next.end)).map((shape) => shape.id);
      setSelectedIds([...new Set([...next.base, ...touched])]);
      return;
    }
    if (resize) {
      // Shift keeps the shape's proportions. Text always keeps them: its height is its font size.
      const keepAspect = event.shiftKey || findShape(resize.shapeId)?.kind === 'text';
      const bounds = resize.fixedEnd
        ? lineFromEndpoints(resize.fixedEnd, event.shiftKey ? snapLineAngle(resize.fixedEnd, point) : point)
        : resizeFromCorner(resize.start, resize.corner, point, keepAspect);
      setResize({ ...resize, bounds });
      if (writeNow()) updateShape(resize.shapeId, bounds);
      return;
    }
    if (!drag) return;
    const moving = canvas.shapes.filter((shape) => drag.starts[shape.id]);
    if (moving.length === 0) return setDrag(null);
    // The group stops together at the canvas edge, so the shapes keep their places relative to each other.
    const delta = clampGroupDelta(
      moving.map((shape) => ({ ...shape, ...drag.starts[shape.id] })),
      { x: point.x - drag.origin.x, y: point.y - drag.origin.y },
    );
    const moved = drag.moved || Math.abs(delta.x) > DRAG_THRESHOLD || Math.abs(delta.y) > DRAG_THRESHOLD;
    setDrag({ ...drag, delta, moved });
    if (moved && writeNow()) {
      // One write for the whole group, so it moves as one for everyone else too.
      updateShapes(Object.fromEntries(moving.map((shape) => [shape.id, { x: drag.starts[shape.id].x + delta.x, y: drag.starts[shape.id].y + delta.y }])));
    }
  };

  const finishDraft = (finished: Draft) => {
    const drawn = draftBounds(finished);
    const isLine = finished.kind === 'line';
    // A line is drawn once it has some length. Other shapes need some size both ways.
    const wasDrawn = isLine
      ? Math.hypot(drawn.width, drawn.height) >= MIN_DRAWN_SIZE
      : drawn.width >= MIN_DRAWN_SIZE && drawn.height >= MIN_DRAWN_SIZE;
    const size = wasDrawn ? { width: drawn.width, height: drawn.height } : DEFAULT_SHAPE_SIZE[finished.kind];
    // A click places the default size centred on the pointer. A drag uses the drawn rectangle.
    const origin = wasDrawn ? drawn : { x: finished.start.x - size.width / 2, y: finished.start.y - size.height / 2 };
    const id = addShape({
      kind: finished.kind,
      ...size,
      x: Math.round(clamp(origin.x, 0, CANVAS_WIDTH - size.width)),
      y: Math.round(clamp(origin.y, 0, CANVAS_HEIGHT - size.height)),
      color: newShapeColor,
      text: '',
      ...(isLine ? { flip: wasDrawn && drawn.flip === true } : {}),
    });
    // Like tldraw and Excalidraw: after one shape, return to the select tool with it selected.
    setTool('select');
    setSelectedIds([id]);
    // A new note is ready to type into.
    if (finished.kind === 'note') setEditingId(id);
  };

  const setColor = (color: string) => {
    setNewShapeColor(color);
    if (tool === 'select') updateShapes(Object.fromEntries(selectedShapes.map((shape) => [shape.id, { color }])));
  };

  const onPointerUp = () => {
    if (agentDrag) {
      if (agentDrag.moved) moveAgent(agentDrag.agentId, agentDrag.position);
      else onOpenAgent(agentDrag.agentId);
      setAgentDrag(null);
    }
    if (draft) {
      finishDraft(draft);
      setDraft(null);
    }
    if (marquee) setMarquee(null);
    if (drag) {
      if (drag.moved) {
        updateShapes(Object.fromEntries(Object.entries(drag.starts).map(([id, start]) => [id, { x: start.x + drag.delta.x, y: start.y + drag.delta.y }])));
      }
      setDrag(null);
    }
    if (resize) {
      updateShape(resize.shapeId, resize.bounds);
      setResize(null);
    }
  };

  /** A shape where this client's gesture has it, ahead of the echo from LiveObjects. */
  const positioned = (shape: Shape): Shape => {
    if (resize?.shapeId === shape.id) return { ...shape, ...resize.bounds };
    const start = drag?.starts[shape.id];
    if (drag && start) return { ...shape, x: start.x + drag.delta.x, y: start.y + drag.delta.y };
    return shape;
  };

  const placedAgent = (agent: AgentActor): AgentActor =>
    agentDrag?.agentId === agent.id && agentDrag.moved ? { ...agent, ...agentDrag.position } : agent;

  const canvasCursor =
    tool === 'ai' ? AI_CURSOR
    : tool === 'text' ? 'text'
    : isDrawTool(tool) ? 'crosshair'
    : resize ? (resize.fixedEnd ? 'move' : HANDLE_CURSOR[resize.corner])
    : drag?.moved || agentDrag?.moved ? 'grabbing'
    : 'default';
  // Handles and outlines keep their on-screen size whatever the canvas is scaled to.
  const pixel = 1 / Math.max(scale, 0.01);
  const handleSize = (touch ? TOUCH_HANDLE_SIZE : HANDLE_SIZE) * pixel;
  const handleShape = tool === 'select' && singleShape && !drag?.moved && editingId !== singleShape.id ? positioned(singleShape) : undefined;
  const marqueeBounds = marquee ? boundsBetween(marquee.start, marquee.end) : undefined;
  const draftShape: Shape | null =
    draft && (draft.kind === 'line' ? Math.hypot(draftBounds(draft).width, draftBounds(draft).height) >= 3 : draftBounds(draft).width >= 2 && draftBounds(draft).height >= 2)
      ? { id: 'draft', kind: draft.kind, ...draftBounds(draft), color: newShapeColor, text: '', z: 0 }
      : null;

  return (
    <div className="flex h-full w-full flex-col items-center gap-2 sm:gap-3">
      <Toolbar
        tool={tool}
        onChange={chooseTool}
        color={tool === 'select' && selectedShapes.length > 0 ? selectedShapes[0].color : newShapeColor}
        onColor={setColor}
        canDelete={tool === 'select' && selectedShapes.length > 0}
        onDelete={deleteSelected}
      />

      {/* The frame is as big as fits the space left, whichever of width and height runs out first. */}
      <div className="flex min-h-0 w-full flex-1 items-center justify-center [container-type:size] portrait:items-start">
        <div
          ref={frameRef}
          className="relative shrink-0 overflow-visible rounded-xl shadow-lg ring-1 ring-slate-300"
          style={{ aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}`, width: `min(100cqw, 100cqh * ${CANVAS_WIDTH / CANVAS_HEIGHT})` }}
        >
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
            className="block h-full w-full touch-none select-none rounded-xl"
            style={{ backgroundColor: canvas.background, cursor: canvasCursor }}
            data-testid="canvas"
            data-ready={ready}
            data-tool={tool}
            data-background={canvas.background}
            data-selected-count={selectedShapes.length}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            {canvas.shapes.map((stored) => (
              <ShapeView
                key={stored.id}
                shape={positioned(stored)}
                selected={tool === 'select' && selectedIds.includes(stored.id)}
                aiHighlight={false}
                cursor={tool === 'select' ? 'grab' : undefined}
                editing={editingId === stored.id}
              />
            ))}

            {/* With several shapes selected, each gets an outline. One shape gets handles instead. */}
            {tool === 'select' &&
              selectedShapes.length > 1 &&
              selectedShapes
                .filter((shape) => shape.kind !== 'line')
                .map(positioned)
                .map((shape) => (
                  <rect
                    key={shape.id}
                    data-testid="selection-outline"
                    x={shape.x}
                    y={shape.y}
                    width={shape.width}
                    height={shape.height}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth={1.5 * pixel}
                    pointerEvents="none"
                  />
                ))}

            {handleShape && (
              <g data-testid="resize-handles">
                <rect
                  visibility={handleShape.kind === 'line' ? 'hidden' : undefined}
                  x={handleShape.x}
                  y={handleShape.y}
                  width={handleShape.width}
                  height={handleShape.height}
                  fill="none"
                  stroke="#2563eb"
                  strokeWidth={pixel}
                  pointerEvents="none"
                />
                {handleCorners(handleShape).map((corner) => {
                  const point = cornerPoint(handleShape, corner);
                  return (
                    <rect
                      key={corner}
                      data-handle={corner}
                      data-testid={`resize-${corner}`}
                      x={point.x - handleSize / 2}
                      y={point.y - handleSize / 2}
                      width={handleSize}
                      height={handleSize}
                      rx={handleSize / 5}
                      fill="#ffffff"
                      stroke="#2563eb"
                      strokeWidth={1.5 * pixel}
                      style={{ cursor: handleShape.kind === 'line' ? 'move' : HANDLE_CURSOR[corner] }}
                    />
                  );
                })}
              </g>
            )}

            {draftShape && (
              <g opacity={0.6} pointerEvents="none" data-testid="draft-shape">
                <ShapeView shape={draftShape} selected={false} aiHighlight={false} />
              </g>
            )}

            {marqueeBounds && (marqueeBounds.width > 2 || marqueeBounds.height > 2) && (
              <rect
                data-testid="marquee"
                {...marqueeBounds}
                fill="#2563eb"
                fillOpacity={0.08}
                stroke="#2563eb"
                strokeWidth={pixel}
                strokeDasharray={`${4 * pixel} ${3 * pixel}`}
                pointerEvents="none"
              />
            )}

            {/* Agents stand in front of the shapes they work on. */}
            {agents.map((agent) => (
              <AgentSprite key={agent.id} agent={placedAgent(agent)} active={agent.id === activeAgentId} />
            ))}
            {newAgentAt && (
              <g pointerEvents="none">
                <AgentSprite
                  ghost
                  active
                  agent={{ id: 'new', name: newAgentName, ...newAgentAt, color: '#8b5cf6', status: 'idle', statusText: '', goal: '', model: '', notes: '' }}
                />
              </g>
            )}

            <CursorLayer cursors={cursors} scale={scale} />
          </svg>

          {!ready && (
            <div className="absolute inset-0 grid place-items-center rounded-xl bg-white/60 text-sm text-slate-500">
              Connecting to the canvas…
            </div>
          )}

          {ready && canvas.shapes.length === 0 && agents.length === 0 && !draft && !newAgentAt && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-xs text-slate-400 sm:text-sm">
              <p>
                The canvas is empty.
                <br />
                Pick a shape or the text tool in the toolbar and click here, or choose Ask AI to add an agent.
              </p>
            </div>
          )}

          {tool === 'ai' && !newAgentAt && ready && (
            <p className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full whitespace-nowrap bg-violet-600/90 px-3 py-1 text-xs text-white shadow">
              Click where the new agent should stand
            </p>
          )}

          {editingShape && hasEditableText(editingShape.kind) && (
            <TextEditor
              shape={positioned(editingShape)}
              scale={scale}
              onChange={(text) => editText(editingShape, text)}
              onDone={finishEditing}
            />
          )}

          {newAgentAt && (
            <AgentCreator
              key={`${newAgentAt.x},${newAgentAt.y}`}
              point={newAgentAt}
              scale={scale}
              defaultName={newAgentName}
              suggestions={agentSuggestions.suggestions}
              refreshing={agentSuggestions.refreshing}
              onClose={() => setNewAgentAt(null)}
              onAdd={(name, job, model) => {
                usedAgentNames.current.push(name);
                onAddAgent({ name, model, ...newAgentAt }, job);
                setNewAgentAt(null);
                // The agent is on the canvas: go back to selecting, as after drawing a shape.
                setTool('select');
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
