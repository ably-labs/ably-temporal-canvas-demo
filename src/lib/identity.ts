/**
 * This demo has no login. Each tab picks a random identity and keeps it for the tab's lifetime,
 * so two tabs side by side behave like two collaborators. The browser also remembers the
 * identities its tabs have had, so that a link with `?user=<client id>`, as a notification has,
 * opens a tab as that person again.
 */
import { PALETTE } from '../../shared/canvas';
import { type Identity, type KnownIdentities, rememberIdentity, resolveIdentity } from '../../shared/identity';

export type { Identity };

const ADJECTIVES = ['Amber', 'Brisk', 'Calm', 'Deft', 'Eager', 'Fair', 'Glad', 'Keen', 'Lucid', 'Merry', 'Noble', 'Quick'];
const ANIMALS = ['Otter', 'Heron', 'Lynx', 'Finch', 'Badger', 'Marten', 'Puffin', 'Hare', 'Wren', 'Seal', 'Stoat', 'Kite'];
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

export function loadIdentity(): Identity {
  const url = new URL(window.location.href);
  const known = read<KnownIdentities>(() => localStorage, KNOWN_KEY) ?? {};
  const identity = resolveIdentity({
    requested: url.searchParams.get(USER_PARAM),
    current: read<Identity>(() => sessionStorage, STORAGE_KEY),
    known,
    fresh: {
      clientId: `user-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`,
      color: pick(PALETTE.slice(0, 8)),
    },
  });
  write(() => sessionStorage, STORAGE_KEY, identity);
  write(() => localStorage, KNOWN_KEY, rememberIdentity(known, identity));
  // The address is what people copy to share a canvas, and it must not hand out who this is.
  if (url.searchParams.has(USER_PARAM)) {
    url.searchParams.delete(USER_PARAM);
    window.history.replaceState(window.history.state, '', url);
  }
  return identity;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}
