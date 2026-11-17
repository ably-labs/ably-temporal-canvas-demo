import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, clamp, type Shape, type ShapeKind } from '../../shared/canvas';
import type { PromptTarget } from '../../shared/protocol';
import { type CanvasApi, DEFAULT_SHAPE_SIZE } from '../hooks/useCanvas';
import type { Identity } from '../lib/identity';
import { CanvasPopover } from './CanvasPopover';
import { CursorLayer, useLiveCursors } from './Cursors';
import { ShapeView } from './ShapeView';

interface Props {
  api: CanvasApi;
  identity: Identity;
  onAsk(text: string, target: PromptTarget): void;
}

export type Selection = { type: 'shape'; shapeId: string } | { type: 'point'; x: number; y: number } | null;

interface Drag {
  shapeId: string;
  /** Pointer offset from the shape's top-left corner, in canvas units. */
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  moved: boolean;
}

const DRAG_THRESHOLD = 3;
const WRITE_INTERVAL_MS = 40;

export function Canvas({ api, identity, onAsk }: Props) {
  const { canvas, ready, addShape, updateShape, removeShape } = api;
  const svgRef = useRef<SVGSVGElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [selection, setSelection] = useState<Selection>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const lastWrite = useRef(0);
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
      x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
    };
  }, []);

  const selectedShape = selection?.type === 'shape' ? canvas.shapes.find((shape) => shape.id === selection.shapeId) : undefined;

  // Drop the selection when someone else, or the agent, deletes the selected shape. A shape this
  // client has just added is selected before LiveObjects echoes it back, so wait until it was seen.
  const seenSelected = useRef<string | null>(null);
  useEffect(() => {
    if (selection?.type !== 'shape') return;
    if (selectedShape) seenSelected.current = selectedShape.id;
    else if (seenSelected.current === selection.shapeId) setSelection(null);
  }, [selection, selectedShape]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.key === 'Escape') setSelection(null);
      if ((event.key === 'Delete' || event.key === 'Backspace') && selection?.type === 'shape') {
        removeShape(selection.shapeId);
        setSelection(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, removeShape]);

  const onShapePointerDown = (event: ReactPointerEvent, shape: Shape) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    try {
      // Keep receiving the drag when the pointer leaves the canvas.
      svgRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone, for example after a synthetic click.
    }
    const point = toCanvas(event);
    setDrag({ shapeId: shape.id, offsetX: point.x - shape.x, offsetY: point.y - shape.y, x: shape.x, y: shape.y, moved: false });
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const point = toCanvas(event);
    setCursor(point);
    if (!drag) return;
    const shape = canvas.shapes.find((candidate) => candidate.id === drag.shapeId);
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

  const onPointerUp = () => {
    if (!drag) return;
    if (drag.moved) updateShape(drag.shapeId, { x: drag.x, y: drag.y });
    setSelection({ type: 'shape', shapeId: drag.shapeId });
    setDrag(null);
  };

  const onBackgroundPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const point = toCanvas(event);
    setSelection(selection ? null : { type: 'point', x: Math.round(point.x), y: Math.round(point.y) });
  };

  const addShapeAt = (kind: ShapeKind, point: { x: number; y: number }, color: string) => {
    const size = DEFAULT_SHAPE_SIZE[kind];
    const id = addShape({
      kind,
      ...size,
      x: Math.round(clamp(point.x - size.width / 2, 0, CANVAS_WIDTH - size.width)),
      y: Math.round(clamp(point.y - size.height / 2, 0, CANVAS_HEIGHT - size.height)),
      color,
      text: kind === 'note' ? 'Note' : '',
    });
    setSelection({ type: 'shape', shapeId: id });
  };

  const positioned = (shape: Shape): Shape => (drag?.shapeId === shape.id ? { ...shape, x: drag.x, y: drag.y } : shape);

  return (
    <div className="flex h-full w-full items-center justify-center">
      <div
        ref={frameRef}
        className="relative max-h-full w-full overflow-visible rounded-xl shadow-lg ring-1 ring-slate-300"
        style={{ aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}`, maxWidth: `calc((100vh - 7rem) * ${CANVAS_WIDTH / CANVAS_HEIGHT})` }}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
          className="block h-full w-full touch-none select-none rounded-xl"
          style={{ backgroundColor: canvas.background, cursor: drag?.moved ? 'grabbing' : 'crosshair' }}
          data-testid="canvas"
          data-ready={ready}
          data-background={canvas.background}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <rect width={CANVAS_WIDTH} height={CANVAS_HEIGHT} fill="transparent" onPointerDown={onBackgroundPointerDown} />
          {canvas.shapes.map((stored) => {
            const shape = positioned(stored);
            return (
              <ShapeView
                key={shape.id}
                shape={shape}
                selected={selection?.type === 'shape' && selection.shapeId === shape.id}
                onPointerDown={(event) => onShapePointerDown(event, stored)}
              />
            );
          })}
          {selection?.type === 'point' && (
            <g pointerEvents="none">
              <circle cx={selection.x} cy={selection.y} r={9} fill="#8b5cf6" fillOpacity={0.2} />
              <circle cx={selection.x} cy={selection.y} r={3.5} fill="#8b5cf6" />
            </g>
          )}
          <CursorLayer cursors={cursors} scale={scale} />
        </svg>

        {!ready && (
          <div className="absolute inset-0 grid place-items-center rounded-xl bg-white/60 text-sm text-slate-500">
            Connecting to the canvas…
          </div>
        )}

        {ready && canvas.shapes.length === 0 && !selection && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-sm text-slate-400">
            <p>
              The canvas is empty.
              <br />
              Click anywhere to add a shape or ask the agent to draw something.
            </p>
          </div>
        )}

        {selection && !drag?.moved && (
          <CanvasPopover
            selection={selection}
            shape={selectedShape ? positioned(selectedShape) : undefined}
            scale={scale}
            defaultColor={identity.color}
            onClose={() => setSelection(null)}
            onAsk={(text) => {
              onAsk(text, selection.type === 'shape' ? { type: 'shape', shapeId: selection.shapeId } : selection);
              if (selection.type === 'point') setSelection(null);
            }}
            onAddShape={(kind, color) => selection.type === 'point' && addShapeAt(kind, selection, color)}
            onColor={(color) => selectedShape && updateShape(selectedShape.id, { color })}
            onText={(text) => selectedShape && updateShape(selectedShape.id, { text })}
            onDelete={() => {
              if (selectedShape) removeShape(selectedShape.id);
              setSelection(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
