/** People's live cursors, from the canvas's Ably space. */
import { useCallback, useRef, useState } from 'react';
import { useCursors, useMembers } from '@ably/spaces/react';
import type { Identity } from '../lib/identity';

export interface RemoteCursor {
  connectionId: string;
  clientId: string;
  name: string;
  color: string;
  x: number;
  y: number;
}

export function useLiveCursors(identity: Identity) {
  const { others } = useMembers();
  const [positions, setPositions] = useState<Record<string, { clientId: string; x: number; y: number }>>({});

  const { set } = useCursors((update) => {
    if (update.clientId === identity.clientId) return;
    setPositions((previous) => ({
      ...previous,
      [update.connectionId]: { clientId: update.clientId, x: update.position.x, y: update.position.y },
    }));
  });

  const setRef = useRef(set);
  setRef.current = set;
  const setCursor = useCallback((position: { x: number; y: number }) => {
    try {
      setRef.current?.({ position: { x: Math.round(position.x), y: Math.round(position.y) } });
    } catch {
      // The space has not been entered yet.
    }
  }, []);

  const cursors: RemoteCursor[] = [];
  for (const member of others) {
    const position = positions[member.connectionId];
    if (!position || !member.isConnected) continue;
    const profile = (member.profileData ?? {}) as { name?: string; color?: string };
    cursors.push({
      connectionId: member.connectionId,
      clientId: member.clientId,
      name: profile.name ?? member.clientId,
      color: profile.color ?? '#64748b',
      x: position.x,
      y: position.y,
    });
  }
  return { cursors, setCursor };
}

export function CursorLayer({ cursors, scale }: { cursors: RemoteCursor[]; scale: number }) {
  // Cursors keep their on-screen size whatever the canvas is scaled to.
  const size = 1 / Math.max(scale, 0.01);
  return (
    <g pointerEvents="none">
      {cursors.map((cursor) => (
        <g
          key={cursor.connectionId}
          data-testid="cursor-user"
          data-name={cursor.name}
          transform={`translate(${cursor.x} ${cursor.y}) scale(${size})`}
          style={{ transition: 'transform 80ms linear' }}
        >
          <path d="M0 0 L0 17 L4.6 12.8 L7.6 19.6 L10.4 18.4 L7.4 11.6 L13.4 11.4 Z" fill={cursor.color} stroke="#ffffff" strokeWidth={1.4} />
          <g transform="translate(13 19)">
            <rect width={cursor.name.length * 6.6 + 14} height={20} rx={10} fill={cursor.color} />
            <text x={7} y={14} fontSize={11.5} fontWeight={600} fill="#ffffff" fontFamily="Inter, system-ui, sans-serif">
              {cursor.name}
            </text>
          </g>
        </g>
      ))}
    </g>
  );
}
