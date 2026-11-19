/**
 * Push notifications. The browser is what Ably registers as a device, and it is shared: several
 * people can use one browser, each under their own name. So there are two things to keep. The
 * device id belongs to the browser, and is kept while the browser is registered. The bell belongs
 * to a person, and is kept as the client ids of the people who have turned it on here.
 */
import type { PromptUser } from '../../shared/protocol';
import type { Identity } from './identity';

const DEVICE_KEY = 'canvas.pushDeviceId';
const BELLS_KEY = 'canvas.pushBells';

/** The device id this browser registered for push, while it is registered. Shared by its tabs and the people who use it. */
export function pushDeviceId(): string | undefined {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function storePushDeviceId(deviceId: string | undefined): void {
  try {
    if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Storage is unavailable: agents cannot be told how to reach this browser.
  }
}

/**
 * The device this browser can be notified as now: it is registered, and notifications are still
 * allowed. It is the same for everyone who uses the browser, whatever their own bell says.
 */
export function registeredDeviceId(): string | undefined {
  return pushSupported() && Notification.permission === 'granted' ? pushDeviceId() : undefined;
}

/** The client ids of the people who have the bell on in this browser. */
export function bellsOn(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(BELLS_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((clientId): clientId is string => typeof clientId === 'string') : [];
  } catch {
    return [];
  }
}

/** Turns one person's bell on or off in this browser. Gives back whose bells are on after it. */
export function setBell(clientId: string, on: boolean): string[] {
  const bells = bellsOn().filter((other) => other !== clientId);
  if (on) bells.push(clientId);
  try {
    // The last few are enough: an identity nobody has used for a long time can press the bell again.
    localStorage.setItem(BELLS_KEY, JSON.stringify(bells.slice(-50)));
  } catch {
    // Storage is unavailable: the bell lasts until the next reload.
  }
  return bells;
}

/** Turns everyone's bell off in this browser, as when the browser itself can no longer be reached. */
export function clearBells(): void {
  try {
    localStorage.removeItem(BELLS_KEY);
  } catch {
    // Storage is unavailable, so there is nothing kept to clear.
  }
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** Who a request to an agent is from. */
export function promptUser(identity: Identity): PromptUser {
  return { clientId: identity.clientId, name: identity.name };
}

/**
 * Whether the browser itself can receive a push now: notifications are allowed, and the service
 * worker holds a push subscription. Ably's registration is worth nothing without both.
 */
export async function browserIsSubscribed(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const subscriptions = await Promise.all(registrations.map((registration) => registration.pushManager.getSubscription()));
    return subscriptions.some((subscription) => subscription !== null);
  } catch {
    return false;
  }
}

/** Forgets what the Ably SDK keeps about this browser's push registration, the device id and everyone's bell with it. */
export function forgetPushRegistration(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('ably.push.')) localStorage.removeItem(key);
    }
  } catch {
    // Storage is unavailable, so there is nothing kept to forget.
  }
  storePushDeviceId(undefined);
  clearBells();
}
