/** Who is on the canvas, from the members of its Ably space: people and, while it works, the agent. */
import { useMembers } from '@ably/spaces/react';
import type { SpaceMember } from '@ably/spaces';
import { AGENT_CLIENT_ID } from '../../shared/config';
import { initials } from '../lib/identity';

interface Profile {
  name?: string;
  color?: string;
  kind?: 'user' | 'agent';
  status?: string;
}

const MAX_VISIBLE = 6;

export function AvatarStack({ selfClientId }: { selfClientId: string }) {
  const { members } = useMembers();

  // One avatar per client id: a person with two tabs open is two members of the space.
  const byClient = new Map<string, SpaceMember>();
  for (const member of members) {
    if (member.isConnected && !byClient.has(member.clientId)) byClient.set(member.clientId, member);
  }
  const rank = (member: SpaceMember) => (member.clientId === AGENT_CLIENT_ID ? 0 : member.clientId === selfClientId ? 1 : 2);
  const present = [...byClient.values()].sort((a, b) => rank(a) - rank(b) || a.clientId.localeCompare(b.clientId));
  const visible = present.slice(0, MAX_VISIBLE);
  const hidden = present.length - visible.length;

  return (
    <div className="flex items-center gap-3" data-testid="avatar-stack">
      <ul className="flex -space-x-2">
        {visible.map((member) => {
          const profile = (member.profileData ?? {}) as Profile;
          const isAgent = member.clientId === AGENT_CLIENT_ID || profile.kind === 'agent';
          const isSelf = member.clientId === selfClientId;
          const name = profile.name ?? member.clientId;
          const title = isAgent ? `${name} · ${profile.status ?? 'working'}` : isSelf ? `${name} (you)` : name;
          return (
            <li
              key={member.clientId}
              title={title}
              data-testid={isAgent ? 'avatar-agent' : 'avatar-user'}
              data-name={name}
              className={`relative grid h-9 w-9 place-items-center rounded-full border-2 border-white text-xs font-semibold text-white shadow-sm ${
                isAgent ? 'bg-gradient-to-br from-violet-500 to-fuchsia-500' : ''
              }`}
              style={isAgent ? undefined : { backgroundColor: profile.color ?? '#64748b' }}
            >
              {isAgent ? <SparkleIcon /> : initials(name)}
              {isAgent && (
                <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 animate-pulse rounded-full border-2 border-white bg-emerald-400" />
              )}
              {isSelf && <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" />}
            </li>
          );
        })}
        {hidden > 0 && (
          <li className="grid h-9 w-9 place-items-center rounded-full border-2 border-white bg-slate-200 text-xs font-semibold text-slate-600">
            +{hidden}
          </li>
        )}
      </ul>
      <span className="text-xs text-slate-500">
        {present.length === 0 ? 'Connecting…' : `${present.length} here`}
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
