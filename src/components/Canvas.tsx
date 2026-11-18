import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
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
import type { PromptTarget } from '../../shared/protocol';
import { type CanvasApi, DEFAULT_SHAPE_SIZE } from '../hooks/useCanvas';
import type { Identity } from '../lib/identity';
import { measureTextWidth } from '../lib/measure-text';
import { type AiTarget, AiTooltip } from './AiTooltip';
import { type Bounds, type Corner, cornerPoint, CORNERS, isCorner, resizeFromCorner } from '../lib/resize';
import { CursorLayer, useLiveCursors } from './Cursors';
import { ShapeView } from './ShapeView';
import { TextEditor } from './TextEditor';
import { type DrawnKind, isDrawTool, type Tool, Toolbar, toolForKey } from './Toolbar';

interface Props {
  api: CanvasApi;
  identity: Identity;
  onAsk(text: string, target: PromptTarget): void;
}

/** A shape being moved with the select tool. */
interface Drag {
  shapeId: string;
  /** Pointer offset from the shape's top-left corner, in canvas units. */
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  moved: boolean;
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
/** The size of a resize handle, in screen pixels. */
const HANDLE_SIZE = 10;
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

export function Canvas({ api, identity, onAsk }: Props) {
  const { canvas, ready, addShape, updateShape, removeShape } = api;
  const svgRef = useRef<SVGSVGElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [tool, setTool] = useState<Tool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aiTarget, setAiTarget] = useState<AiTarget | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  /** The text shape or note whose words are being edited in place. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newShapeColor, setNewShapeColor] = useState(identity.color);
  const lastWrite = useRef(0);
  /** The last press on a shape, to tell a double press from two single ones. */
  const lastPress = useRef({ shapeId: '', at: 0 });
  const { cursors, setCursor } = useLiveCursors(identity);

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
  const selectedShape = findShape(selectedId);
  const aiShape = aiTarget?.type === 'shape' ? findShape(aiTarget.shapeId) : undefined;
  const editingShape = findShape(editingId);

  /** Ends in-place editing. Text with no words is removed, since nobody could see or select it. */
  const finishEditing = () => {
    if (editingShape?.kind === 'text' && !editingShape.text.trim()) {
      removeShape(editingShape.id);
      if (selectedId === editingShape.id) setSelectedId(null);
    }
    setEditingId(null);
  };

  const editText = (shape: Shape, text: string) => {
    // A text shape is as wide as its words, so its selection box and handles fit it.
    if (shape.kind === 'text') updateShape(shape.id, { text, width: measureTextWidth(text, textFontSize(shape.height)) });
    else updateShape(shape.id, { text });
  };

  const chooseTool = useCallback(
    (next: Tool) => {
      setTool(next);
      setDraft(null);
      setDrag(null);
      setResize(null);
      setEditingId(null);
      // Switching to the AI tool with a shape selected asks about that shape straight away.
      setAiTarget(next === 'ai' && selectedId ? { type: 'shape', shapeId: selectedId } : null);
      if (next !== 'select') setSelectedId(null);
    },
    [selectedId],
  );

  // Drop the selection when someone else, or the agent, deletes the selected shape. A shape this
  // client has just added is selected before LiveObjects echoes it back, so wait until it was seen.
  const seenSelected = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId) return;
    if (selectedShape) seenSelected.current = selectedShape.id;
    else if (seenSelected.current === selectedId) setSelectedId(null);
  }, [selectedId, selectedShape]);

  // The same for the shape the AI tooltip is about.
  useEffect(() => {
    if (aiTarget?.type === 'shape' && ready && !aiShape) setAiTarget(null);
  }, [aiTarget, aiShape, ready]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (aiTarget) setAiTarget(null);
        else if (tool !== 'select') chooseTool('select');
        else setSelectedId(null);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
        removeShape(selectedId);
        setSelectedId(null);
        return;
      }
      const shortcut = toolForKey(event.key);
      if (shortcut) chooseTool(shortcut);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tool, aiTarget, selectedId, chooseTool, removeShape]);

  const shapeIdAt = (event: ReactPointerEvent): string | null =>
    (event.target as Element).closest('[data-shape-id]')?.getAttribute('data-shape-id') ?? null;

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
    const shape = findShape(shapeIdAt(event));

    if (tool === 'ai') {
      setAiTarget(shape ? { type: 'shape', shapeId: shape.id } : { type: 'point', x: Math.round(point.x), y: Math.round(point.y) });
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
      setSelectedId(id);
      setEditingId(id);
      return;
    }
    capturePointer(event);
    if (isDrawTool(tool)) {
      setDraft({ kind: tool, start: point, end: point });
      return;
    }
    const corner = (event.target as Element).closest('[data-handle]')?.getAttribute('data-handle');
    if (isCorner(corner) && selectedShape) {
      const { x, y, width, height, flip } = selectedShape;
      // A line's handles are its two ends: the one that was not pressed stays where it is.
      const fixedEnd =
        selectedShape.kind === 'line'
          ? lineEndpoints(selectedShape).find((end) => end.x !== cornerPoint(selectedShape, corner).x)
          : undefined;
      setResize({
        shapeId: selectedShape.id,
        corner,
        start: { x, y, width, height },
        bounds: { x, y, width, height, ...(selectedShape.kind === 'line' ? { flip } : {}) },
        fixedEnd,
      });
      return;
    }
    if (shape) {
      // Pressing a text shape or a note twice edits its words. Pointer events are used rather than
      // `dblclick`, so it also works for touch and pen.
      const now = performance.now();
      const doublePress = lastPress.current.shapeId === shape.id && now - lastPress.current.at < DOUBLE_PRESS_MS;
      lastPress.current = { shapeId: shape.id, at: now };
      setSelectedId(shape.id);
      if (doublePress && hasEditableText(shape.kind)) {
        // Without this, the press moves focus away from the editor as soon as it opens.
        event.preventDefault();
        setEditingId(shape.id);
        return;
      }
      setDrag({ shapeId: shape.id, offsetX: point.x - shape.x, offsetY: point.y - shape.y, x: shape.x, y: shape.y, moved: false });
    } else {
      setSelectedId(null);
    }
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const point = toCanvas(event);
    setCursor(point);
    if (tool === 'ai') setHoveredId(shapeIdAt(event));
    // Shift snaps a line to the nearest 45 degrees.
    if (draft) return setDraft({ ...draft, end: draft.kind === 'line' && event.shiftKey ? snapLineAngle(draft.start, point) : point });
    if (resize) {
      // Shift keeps the shape's proportions. Text always keeps them: its height is its font size.
      const keepAspect = event.shiftKey || findShape(resize.shapeId)?.kind === 'text';
      const bounds = resize.fixedEnd
        ? lineFromEndpoints(resize.fixedEnd, event.shiftKey ? snapLineAngle(resize.fixedEnd, point) : point)
        : resizeFromCorner(resize.start, resize.corner, point, keepAspect);
      setResize({ ...resize, bounds });
      if (performance.now() - lastWrite.current > WRITE_INTERVAL_MS) {
        lastWrite.current = performance.now();
        updateShape(resize.shapeId, bounds);
      }
      return;
    }
    if (!drag) return;
    const shape = findShape(drag.shapeId);
    if (!shape) return setDrag(null);
    const x = Math.round(clamp(point.x - drag.offsetX, 0, CANVAS_WIDTH - shape.width));
    const y = Math.round(clamp(point.y - drag.offsetY, 0, CANVAS_HEIGHT - shape.height));
    const moved = drag.moved || Math.abs(x - shape.x) > DRAG_THRESHOLD || Math.abs(y - shape.y) > DRAG_THRESHOLD;
    setDrag({ ...drag, x, y, moved });
    // Share the move while it happens, at a rate that keeps the channel quiet.
    if (moved && performance.now() - lastWrite.current > WRITE_INTERVAL_MS) {
      lastWrite.current = performance.now();
      updateShape(shape.id, { x, y });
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
    setSelectedId(id);
    // A new note is ready to type into.
    if (finished.kind === 'note') setEditingId(id);
  };

  const setColor = (color: string) => {
    setNewShapeColor(color);
    if (tool === 'select' && selectedShape) updateShape(selectedShape.id, { color });
  };

  const deleteSelected = () => {
    if (selectedShape) removeShape(selectedShape.id);
    setSelectedId(null);
    setEditingId(null);
  };

  const onPointerUp = () => {
    if (draft) {
      finishDraft(draft);
      setDraft(null);
    }
    if (drag) {
      if (drag.moved) updateShape(drag.shapeId, { x: drag.x, y: drag.y });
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
    if (drag?.shapeId === shape.id) return { ...shape, x: drag.x, y: drag.y };
    return shape;
  };

  const ask = (text: string) => {
    if (!aiTarget) return;
    onAsk(text, aiTarget);
    setAiTarget(null);
  };

  const canvasCursor =
    tool === 'ai' ? AI_CURSOR
    : tool === 'text' ? 'text'
    : isDrawTool(tool) ? 'crosshair'
    : resize ? (resize.fixedEnd ? 'move' : HANDLE_CURSOR[resize.corner])
    : drag?.moved ? 'grabbing'
    : 'default';
  // Handles keep their on-screen size whatever the canvas is scaled to.
  const handleSize = HANDLE_SIZE / Math.max(scale, 0.01);
  const handleShape =
    tool === 'select' && selectedShape && !drag?.moved && editingId !== selectedShape.id ? positioned(selectedShape) : undefined;
  const draftShape: Shape | null =
    draft && (draft.kind === 'line' ? Math.hypot(draftBounds(draft).width, draftBounds(draft).height) >= 3 : draftBounds(draft).width >= 2 && draftBounds(draft).height >= 2)
      ? { id: 'draft', kind: draft.kind, ...draftBounds(draft), color: newShapeColor, text: '', z: 0 }
      : null;

  return (
    <div className="flex h-full w-full flex-col items-center gap-3">
      <Toolbar
        tool={tool}
        onChange={chooseTool}
        color={tool === 'select' && selectedShape ? selectedShape.color : newShapeColor}
        onColor={setColor}
        canDelete={tool === 'select' && Boolean(selectedShape)}
        onDelete={deleteSelected}
      />

      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <div
          ref={frameRef}
          className="relative max-h-full w-full overflow-visible rounded-xl shadow-lg ring-1 ring-slate-300"
          style={{ aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}`, maxWidth: `calc((100vh - 11rem) * ${CANVAS_WIDTH / CANVAS_HEIGHT})` }}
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
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => setHoveredId(null)}
          >
            {canvas.shapes.map((stored) => (
              <ShapeView
                key={stored.id}
                shape={positioned(stored)}
                selected={tool === 'select' && selectedId === stored.id}
                aiHighlight={tool === 'ai' && (hoveredId === stored.id || (aiTarget?.type === 'shape' && aiTarget.shapeId === stored.id))}
                cursor={tool === 'select' ? 'grab' : undefined}
                editing={editingId === stored.id}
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
                  strokeWidth={1 / Math.max(scale, 0.01)}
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
                      strokeWidth={1.5 / Math.max(scale, 0.01)}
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
            {aiTarget?.type === 'point' && (
              <g pointerEvents="none" data-testid="ai-point">
                <circle cx={aiTarget.x} cy={aiTarget.y} r={10} fill="#8b5cf6" fillOpacity={0.2} />
                <circle cx={aiTarget.x} cy={aiTarget.y} r={3.5} fill="#8b5cf6" />
              </g>
            )}
            <CursorLayer cursors={cursors} scale={scale} />
          </svg>

          {!ready && (
            <div className="absolute inset-0 grid place-items-center rounded-xl bg-white/60 text-sm text-slate-500">
              Connecting to the canvas…
            </div>
          )}

          {ready && canvas.shapes.length === 0 && !draft && !aiTarget && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-sm text-slate-400">
              <p>
                The canvas is empty.
                <br />
                Pick a shape or the text tool in the toolbar and click here, or choose Ask AI and click anywhere.
              </p>
            </div>
          )}

          {tool === 'ai' && !aiTarget && ready && (
            <p className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-violet-600/90 px-3 py-1 text-xs text-white shadow">
              Click a shape or an empty spot to ask the agent about it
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

          {aiTarget && (
            <AiTooltip
              target={aiTarget}
              shape={aiShape ? positioned(aiShape) : undefined}
              scale={scale}
              onAsk={ask}
              onClose={() => setAiTarget(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
