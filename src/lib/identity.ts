/**
 * This demo has no login. A person types their name when they open the canvas, and the tab keeps
 * the identity made for it, so two tabs side by side can be two collaborators. The browser also
 * remembers the identities its tabs have had. So a link with `?user=<client id>`, as a
 * notification has, opens a tab as that person again, and so does typing the same name.
 */
import { PALETTE } from '../../shared/canvas';
import { findIdentity, type Identity, identityForName, type KnownIdentities, lastName, rememberIdentity } from '../../shared/identity';

export type { Identity };

const STORAGE_KEY = 'canvas-demo-identity';
const KNOWN_KEY = 'canvas-demo-identities';
const USER_PARAM = 'user';

const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

function read<T>(storage: () => Storage, key: string): T | undefined {
  try {
    const stored = storage().getItem(key);
    return stored ? (JSON.parse(stored) as T) : undefined;
  } catch {
    // Storage is unavailable, or what it holds is not ours.
    return undefined;
  }
}

function write(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the identity lasts until the next reload.
  }
}

const knownIdentities = (): KnownIdentities => read<KnownIdentities>(() => localStorage, KNOWN_KEY) ?? {};
const requestedUser = (): string | null => new URL(window.location.href).searchParams.get(USER_PARAM);

/** Makes an identity the tab's own, and takes the client id out of the address. */
function keep(identity: Identity): Identity {
  write(() => sessionStorage, STORAGE_KEY, identity);
  write(() => localStorage, KNOWN_KEY, rememberIdentity(knownIdentities(), identity));
  // The address is what people copy to share a canvas, and it must not hand out who this is.
  const url = new URL(window.location.href);
  if (url.searchParams.has(USER_PARAM)) {
    url.searchParams.delete(USER_PARAM);
    window.history.replaceState(window.history.state, '', url);
  }
  return identity;
}

/** The identity this tab has without asking, if any. With none, the person is asked for their name. */
export function loadIdentity(): Identity | undefined {
  const identity = findIdentity({
    requested: requestedUser(),
    current: read<Identity>(() => sessionStorage, STORAGE_KEY),
    known: knownIdentities(),
  });
  return identity && keep(identity);
}

/** The identity for the name a person typed. */
export function createIdentity(name: string): Identity {
  return keep(
    identityForName({
      name,
      requested: requestedUser(),
      known: knownIdentities(),
      fresh: { clientId: `user-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`, color: pick(PALETTE.slice(0, 8)) },
    }),
  );
}

/** The name this browser used last, to offer in the box. */
export function suggestedName(): string {
  return lastName(knownIdentities());
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}
