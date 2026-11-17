/**
 * This demo has no login. Each tab picks a random identity and keeps it for the tab's lifetime,
 * so two tabs side by side behave like two collaborators.
 */
import { PALETTE } from '../../shared/canvas';

export interface Identity {
  clientId: string;
  name: string;
  color: string;
}

const ADJECTIVES = ['Amber', 'Brisk', 'Calm', 'Deft', 'Eager', 'Fair', 'Glad', 'Keen', 'Lucid', 'Merry', 'Noble', 'Quick'];
const ANIMALS = ['Otter', 'Heron', 'Lynx', 'Finch', 'Badger', 'Marten', 'Puffin', 'Hare', 'Wren', 'Seal', 'Stoat', 'Kite'];
const STORAGE_KEY = 'canvas-demo-identity';

const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

export function loadIdentity(): Identity {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored) return JSON.parse(stored) as Identity;
  } catch {
    // Storage is unavailable: fall through to a fresh identity.
  }
  const identity: Identity = {
    clientId: `user-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`,
    color: pick(PALETTE.slice(0, 8)),
  };
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Without storage the identity lasts until the next reload.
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
