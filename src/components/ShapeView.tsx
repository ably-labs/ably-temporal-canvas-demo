import { LINE_THICKNESS, lineEndpoints, readableTextColor, type Shape, textFontSize } from '../../shared/canvas';
import { TEXT_FONT_FAMILY, TEXT_FONT_WEIGHT } from '../lib/measure-text';

interface Props {
  shape: Shape;
  /** Selected with the select tool. */
  selected: boolean;
  /** Hovered or targeted with the AI tool. */
  aiHighlight: boolean;
  cursor?: string;
  /** The shape's words are being edited in place, so the editor shows them instead. */
  editing?: boolean;
}

/** Draws one shape. The canvas handles pointer events, and finds the shape by `data-shape-id`. */
export function ShapeView({ shape, selected, aiHighlight, cursor, editing = false }: Props) {
  const { x, y, width, height, color } = shape;
  const common = {
    fill: color,
    stroke: aiHighlight ? '#a855f7' : selected ? '#2563eb' : 'rgba(15, 23, 42, 0.18)',
    strokeWidth: aiHighlight || selected ? 3 : 1,
    strokeDasharray: aiHighlight ? '7 5' : undefined,
    style: { transition: 'fill 250ms ease' },
  };

  let outline;
  switch (shape.kind) {
    case 'line': {
      const [from, to] = lineEndpoints(shape);
      const ends = { x1: from.x, y1: from.y, x2: to.x, y2: to.y, strokeLinecap: 'round' as const };
      outline = (
        <>
          {/* A wide, invisible stroke, so a thin line is easy to press. */}
          <line {...ends} stroke="transparent" strokeWidth={LINE_THICKNESS + 14} pointerEvents="stroke" />
          {(selected || aiHighlight) && (
            <line
              {...ends}
              stroke={aiHighlight ? '#a855f7' : '#2563eb'}
              strokeWidth={LINE_THICKNESS + 6}
              strokeOpacity={0.35}
              pointerEvents="none"
            />
          )}
          <line {...ends} stroke={color} strokeWidth={LINE_THICKNESS} pointerEvents="none" style={{ transition: 'stroke 250ms ease' }} />
        </>
      );
      break;
    }
    case 'text': {
      // Words with no background. The transparent box is what the pointer hits.
      const fontSize = textFontSize(height);
      outline = (
        <>
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            fill="transparent"
            stroke={aiHighlight ? '#a855f7' : 'none'}
            strokeWidth={2}
            strokeDasharray="7 5"
          />
          {!editing && (
            <text
              x={x + fontSize * 0.25}
              y={y + height / 2}
              dominantBaseline="central"
              fontSize={fontSize}
              fontWeight={TEXT_FONT_WEIGHT}
              fontFamily={TEXT_FONT_FAMILY}
              fill={color}
              style={{ transition: 'fill 250ms ease', whiteSpace: 'pre' }}
            >
              {shape.text}
            </text>
          )}
        </>
      );
      break;
    }
    case 'ellipse':
      outline = <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} {...common} />;
      break;
    case 'triangle':
      outline = (
        <polygon points={`${x + width / 2},${y} ${x + width},${y + height} ${x},${y + height}`} strokeLinejoin="round" {...common} />
      );
      break;
    case 'note':
      outline = (
        <>
          <rect x={x} y={y} width={width} height={height} rx={4} {...common} filter="drop-shadow(0 3px 4px rgba(15,23,42,0.18))" />
          <polygon
            points={`${x + width - 18},${y + height} ${x + width},${y + height - 18} ${x + width},${y + height}`}
            fill="rgba(15, 23, 42, 0.14)"
          />
        </>
      );
      break;
    default:
      outline = <rect x={x} y={y} width={width} height={height} rx={12} {...common} />;
  }

  return (
    <g
      data-testid="shape"
      data-shape-id={shape.id}
      data-kind={shape.kind}
      data-color={shape.color}
      data-x={shape.x}
      data-y={shape.y}
      data-selected={selected}
      data-ai-highlight={aiHighlight}
      style={{ cursor }}
    >
      {outline}
      {shape.text && shape.kind !== 'text' && shape.kind !== 'line' && !editing && (
        <foreignObject x={x} y={y} width={width} height={height} pointerEvents="none">
          <div
            className="flex h-full w-full items-center justify-center overflow-hidden p-2 text-center text-[15px] font-medium leading-tight break-words"
            style={{ color: readableTextColor(color), paddingTop: shape.kind === 'triangle' ? height * 0.35 : undefined }}
          >
            {shape.text}
          </div>
        </foreignObject>
      )}
    </g>
  );
}
