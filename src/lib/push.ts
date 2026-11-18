/**
 * Push notifications for this browser. Turning them on registers the browser with Ably as a
 * device. Its device id then goes with every request to an agent, so the agent can reach this
 * browser when the person is no longer on the canvas.
 */
import type { PromptUser } from '../../shared/protocol';
import type { Identity } from './identity';

const DEVICE_KEY = 'canvas.pushDeviceId';

/** The device id this browser registered for push, if notifications are on. Shared by its tabs. */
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

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** Who a request to an agent is from, with how to reach them once they have left the canvas. */
export function promptUser(identity: Identity): PromptUser {
  const deviceId = pushDeviceId();
  return { clientId: identity.clientId, name: identity.name, ...(deviceId ? { deviceId } : {}) };
}
