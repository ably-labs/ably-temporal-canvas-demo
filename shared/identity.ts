/**
 * Who a tab is. This demo has no login: a person types their name when they open the canvas, and
 * the tab keeps the identity made for it. A link from a notification names the person it was sent
 * to, so that the tab it opens is that person again without asking.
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

export const MAX_NAME_LENGTH = 40;

/** A name as someone typed it, tidied: one space between words, and not too long. */
export function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
}

/**
 * The identity a tab has without asking. A client id in the address wins, if this browser
 * remembers whose it is. Otherwise it is the identity the tab already has. With neither, the
 * person is asked for their name.
 */
export function findIdentity(input: {
  /** The `user` parameter of the address, if any. */
  requested: string | null;
  /** The identity this tab already has. */
  current: Identity | undefined;
  known: KnownIdentities;
}): Identity | undefined {
  const { requested, current, known } = input;
  if (requested && CLIENT_ID.test(requested)) {
    if (current?.clientId === requested) return current;
    const remembered = known[requested];
    return remembered ? { clientId: requested, ...remembered } : undefined;
  }
  return current;
}

/**
 * The identity for the name someone typed. A client id in the address is theirs to take. Failing
 * that, a name this browser has had before is the same person again, with the same client id and
 * colour, so that agents know them. Anyone else is new.
 */
export function identityForName(input: {
  name: string;
  requested: string | null;
  known: KnownIdentities;
  /** A client id and a colour to use if the person is new. */
  fresh: { clientId: string; color: string };
}): Identity {
  const name = cleanName(input.name);
  const { requested, known, fresh } = input;
  if (requested && CLIENT_ID.test(requested)) return { clientId: requested, name, color: known[requested]?.color ?? fresh.color };
  // The newest of two identities with one name.
  const before = Object.entries(known)
    .reverse()
    .find(([, other]) => other.name.toLowerCase() === name.toLowerCase());
  return before ? { clientId: before[0], name, color: before[1].color } : { clientId: fresh.clientId, name, color: fresh.color };
}

/** The name this browser used last, to offer again. */
export function lastName(known: KnownIdentities): string {
  return Object.values(known).at(-1)?.name ?? '';
}

/** Adds an identity to the ones the browser remembers, newest last, and drops the oldest. */
export function rememberIdentity(known: KnownIdentities, identity: Identity): KnownIdentities {
  const { [identity.clientId]: _, ...others } = known;
  const entries = [...Object.entries(others), [identity.clientId, { name: identity.name, color: identity.color }] as const];
  return Object.fromEntries(entries.slice(-MAX_KNOWN_IDENTITIES));
}
