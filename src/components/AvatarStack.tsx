/**
 * Who is on the canvas: the people, from the members of its Ably space, and the agents, from the
 * canvas's LiveObjects state.
 */
import { useMembers } from '@ably/spaces/react';
import type { SpaceMember } from '@ably/spaces';
import type { AgentActor } from '../../shared/canvas';
import { initials } from '../lib/identity';

interface Profile {
  name?: string;
  color?: string;
}

interface Props {
  selfClientId: string;
  agents: AgentActor[];
  onOpenAgent(agentId: string): void;
}

const MAX_VISIBLE = 8;

export function AvatarStack({ selfClientId, agents, onOpenAgent }: Props) {
  const { members } = useMembers();

  // One avatar per client id: a person with two tabs open is two members of the space.
  const byClient = new Map<string, SpaceMember>();
  for (const member of members) {
    if (member.isConnected && !byClient.has(member.clientId)) byClient.set(member.clientId, member);
  }
  const rank = (member: SpaceMember) => (member.clientId === selfClientId ? 0 : 1);
  const people = [...byClient.values()].sort((a, b) => rank(a) - rank(b) || a.clientId.localeCompare(b.clientId));
  const visibleAgents = agents.slice(0, MAX_VISIBLE);
  const visiblePeople = people.slice(0, Math.max(1, MAX_VISIBLE - visibleAgents.length));
  const hidden = agents.length + people.length - visibleAgents.length - visiblePeople.length;

  return (
    <div className="flex items-center gap-3" data-testid="avatar-stack">
      <ul className="flex -space-x-2">
        {visibleAgents.map((agent) => (
          <li key={`agent-${agent.id}`}>
            <button
              onClick={() => onOpenAgent(agent.id)}
              title={`${agent.name} · ${agent.status === 'idle' ? 'idle' : agent.statusText || 'working'}`}
              data-testid="avatar-agent"
              data-name={agent.name}
              className="relative grid h-9 w-9 place-items-center rounded-full border-2 border-white text-white shadow-sm"
              style={{ backgroundColor: agent.color }}
            >
              <RobotIcon className="h-4 w-4" />
              {agent.status !== 'idle' && (
                <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 animate-pulse rounded-full border-2 border-white bg-emerald-400" />
              )}
            </button>
          </li>
        ))}
        {visiblePeople.map((member) => {
          const profile = (member.profileData ?? {}) as Profile;
          const isSelf = member.clientId === selfClientId;
          const name = profile.name ?? member.clientId;
          return (
            <li
              key={member.clientId}
              title={isSelf ? `${name} (you)` : name}
              data-testid="avatar-user"
              data-name={name}
              className="relative grid h-9 w-9 place-items-center rounded-full border-2 border-white text-xs font-semibold text-white shadow-sm"
              style={{ backgroundColor: profile.color ?? '#64748b' }}
            >
              {initials(name)}
              {isSelf && <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" />}
            </li>
          );
        })}
        {hidden > 0 && (
          <li className="grid h-9 w-9 place-items-center rounded-full border-2 border-white bg-slate-200 text-xs font-semibold text-slate-600">
            +{hidden}
          </li>
        )}
      </ul>
      <span className="hidden text-xs whitespace-nowrap text-slate-500 sm:inline">
        {people.length === 0 ? 'Connecting…' : `${people.length + agents.length} here`}
      </span>
    </div>
  );
}

export function SparkleIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2l1.9 5.6a3 3 0 0 0 1.9 1.9L21.4 11.4a.6.6 0 0 1 0 1.2l-5.6 1.9a3 3 0 0 0-1.9 1.9L12 22l-1.9-5.6a3 3 0 0 0-1.9-1.9l-5.6-1.9a.6.6 0 0 1 0-1.2l5.6-1.9a3 3 0 0 0 1.9-1.9L12 2z" />
    </svg>
  );
}

export function RobotIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 3v3" />
      <rect x="5" y="6" width="14" height="11" rx="3" />
      <path d="M9.5 11h.01M14.5 11h.01M9 20h6M3 11v3M21 11v3" />
    </svg>
  );
}
