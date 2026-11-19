/**
 * Who a tab is. This demo has no login: each tab picks an identity and keeps it. A link from a
 * notification names the person it was sent to, so that the tab it opens is that person again.
 */
import { CLIENT_ID } from './people.js';

export interface Identity {
  clientId: string;
  name: string;
  color: string;
}

/** The identities this browser has had, by client id, oldest first. */
export type KnownIdentities = Record<string, { name: string; color: string }>;

export const MAX_KNOWN_IDENTITIES = 20;

/**
 * The identity for a tab. A client id asked for in the address wins, with the name and colour this
 * browser remembers for it. Otherwise it is the identity the tab already has, or a new one.
 */
export function resolveIdentity(input: {
  /** The `user` parameter of the address, if any. */
  requested: string | null;
  /** The identity this tab already has. */
  current: Identity | undefined;
  known: KnownIdentities;
  fresh: Identity;
}): Identity {
  const { requested, current, known, fresh } = input;
  if (requested && CLIENT_ID.test(requested)) {
    if (current?.clientId === requested) return current;
    const remembered = known[requested];
    return { clientId: requested, name: remembered?.name ?? fresh.name, color: remembered?.color ?? fresh.color };
  }
  return current ?? fresh;
}

/** Adds an identity to the ones the browser remembers, newest last, and drops the oldest. */
export function rememberIdentity(known: KnownIdentities, identity: Identity): KnownIdentities {
  const { [identity.clientId]: _, ...others } = known;
  const entries = [...Object.entries(others), [identity.clientId, { name: identity.name, color: identity.color }] as const];
  return Object.fromEntries(entries.slice(-MAX_KNOWN_IDENTITIES));
}
