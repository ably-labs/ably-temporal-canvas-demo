/**
 * An agent as an actor on the canvas: a small robot that walks to what it is working on, with its
 * name and what it is doing underneath. Its position and status come from LiveObjects.
 */
import { type AgentActor, AGENT_SIZE } from '../../shared/canvas';

interface Props {
  agent: AgentActor;
  /** This agent's chat is open in the panel. */
  active: boolean;
  /** Not on the canvas yet: a preview of where a new agent will stand. */
  ghost?: boolean;
}

const HALF = AGENT_SIZE / 2;

export function AgentSprite({ agent, active, ghost = false }: Props) {
  const busy = agent.status !== 'idle';
  const status = agent.statusText || (agent.status === 'thinking' ? 'Thinking' : agent.status === 'working' ? 'Working' : '');
  const nameWidth = agent.name.length * 7.4 + 18;
  const statusWidth = status.length * 6.3 + 16;

  return (
    <g
      data-testid={ghost ? 'agent-ghost' : 'agent-sprite'}
      data-agent-id={ghost ? undefined : agent.id}
      data-name={agent.name}
      data-status={agent.status}
      data-status-text={status}
      data-x={agent.x}
      data-y={agent.y}
      opacity={ghost ? 0.55 : 1}
      // The transform is a style, so the sprite walks to its new position instead of jumping.
      style={{
        transform: `translate(${agent.x}px, ${agent.y}px)`,
        transition: ghost ? undefined : 'transform 450ms cubic-bezier(0.3, 0.7, 0.3, 1)',
        cursor: ghost ? undefined : 'pointer',
      }}
    >
      {active && <circle r={HALF + 9} fill={agent.color} fillOpacity={0.16} stroke={agent.color} strokeWidth={2} strokeDasharray="5 5" />}
      <ellipse cy={HALF - 2} rx={HALF * 0.62} ry={5} fill="rgba(15, 23, 42, 0.18)" />
      <g className={busy && !ghost ? 'agent-bob' : undefined}>
        {/* Antenna */}
        <line x1={0} y1={-HALF + 9} x2={0} y2={-HALF + 1} stroke="#0f172a" strokeWidth={2.5} strokeLinecap="round" />
        <circle cx={0} cy={-HALF} r={3.6} fill={busy ? '#facc15' : agent.color} stroke="#0f172a" strokeWidth={1.5} />
        {/* Head */}
        <rect x={-19} y={-HALF + 8} width={38} height={27} rx={9} fill={agent.color} stroke="#0f172a" strokeWidth={2.5} />
        <rect x={-13} y={-HALF + 14} width={26} height={14} rx={6} fill="#0f172a" />
        <circle cx={-6} cy={-HALF + 21} r={3} fill="#ffffff" className={busy && !ghost ? 'agent-blink' : undefined} />
        <circle cx={6} cy={-HALF + 21} r={3} fill="#ffffff" className={busy && !ghost ? 'agent-blink' : undefined} />
        {/* Body, arms and feet */}
        <rect x={-13} y={7} width={26} height={15} rx={5} fill={agent.color} stroke="#0f172a" strokeWidth={2.5} />
        <line x1={-13} y1={12} x2={-20} y2={17} stroke="#0f172a" strokeWidth={2.5} strokeLinecap="round" />
        <line x1={13} y1={12} x2={20} y2={17} stroke="#0f172a" strokeWidth={2.5} strokeLinecap="round" />
        <rect x={-10} y={21} width={7} height={5} rx={2} fill="#0f172a" />
        <rect x={3} y={21} width={7} height={5} rx={2} fill="#0f172a" />
      </g>

      {/* A wide hit area, so the sprite is easy to press. */}
      <rect x={-HALF} y={-HALF - 4} width={AGENT_SIZE} height={AGENT_SIZE + 6} fill="transparent" />

      <g transform={`translate(0 ${HALF + 12})`} pointerEvents="none">
        <rect x={-nameWidth / 2} y={-10} width={nameWidth} height={20} rx={10} fill="#0f172a" />
        <text y={4.5} textAnchor="middle" fontSize={12} fontWeight={600} fill="#ffffff" fontFamily="Inter, system-ui, sans-serif">
          {agent.name}
        </text>
        {status && (
          <g transform="translate(0 23)" data-testid="agent-status-line">
            <rect x={-statusWidth / 2} y={-10} width={statusWidth} height={19} rx={9.5} fill="#ffffff" stroke={agent.color} strokeWidth={1.5} />
            <text y={3.5} textAnchor="middle" fontSize={11} fontStyle="italic" fill="#334155" fontFamily="Inter, system-ui, sans-serif">
              {status}
              {busy ? '…' : ''}
            </text>
          </g>
        )}
      </g>
    </g>
  );
}
