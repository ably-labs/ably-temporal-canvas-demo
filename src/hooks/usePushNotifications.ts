import { useCallback, useEffect, useState } from 'react';
import type { PubSubClient } from '@ably/pubsub-device';
import { usePubSubClient } from '@ably/pubsub-device/react';
import { bellsOn, browserIsSubscribed, clearBells, forgetPushRegistration, pushSupported, registeredDeviceId, setBell, storePushDeviceId } from '../lib/push';

/** `blocked`: the person refused notifications in the browser, and only they can allow them again. */
export type PushState = 'unsupported' | 'off' | 'on' | 'blocked' | 'working';

function currentState(clientId: string): PushState {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return registeredDeviceId() && bellsOn().includes(clientId) ? 'on' : 'off';
}

export interface PushNotifications {
  /** This person's bell. */
  state: PushState;
  /**
   * The device this browser is registered as, if anyone using it has the bell on. It says which
   * browser this is, also for a person whose own bell is off.
   */
  deviceId: string | undefined;
  toggle(): void;
}

/**
 * One person's bell: whether agents may send them push notifications in this browser, and the way
 * to turn that on and off. The browser is registered with Ably while anyone's bell is on in it.
 * Turning the bell on asks for permission, so it has to be called from a press.
 */
export function usePushNotifications(clientId: string, onError: (message: string) => void): PushNotifications {
  const client = usePubSubClient() as PubSubClient;
  const [state, setState] = useState<PushState>(() => currentState(clientId));
  const [deviceId, setDeviceId] = useState(registeredDeviceId);
  const refresh = useCallback(() => {
    setState(currentState(clientId));
    setDeviceId(registeredDeviceId());
  }, [clientId]);

  // The browser looks registered, but it has dropped its subscription: every bell in it is off.
  useEffect(() => {
    if (!registeredDeviceId()) return;
    let cancelled = false;
    browserIsSubscribed().then((subscribed) => {
      if (cancelled || subscribed) return;
      storePushDeviceId(undefined);
      clearBells();
      refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  // Another tab of this browser turned a bell on or off. It may have been someone else's, which
  // still changes whether the browser is registered.
  useEffect(() => {
    const onStorage = () => {
      setState((previous) => (previous === 'working' ? previous : currentState(clientId)));
      setDeviceId(registeredDeviceId());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clientId]);

  const toggle = useCallback(() => {
    const turnOn = state === 'off';
    if (!turnOn && state !== 'on') return;
    setState('working');
    (async () => {
      if (turnOn) {
        // Ask for permission first, while the press still counts as the person's own act. The
        // steps below wait on the network, and a browser may not show the prompt after that.
        if (Notification.permission === 'default' && (await Notification.requestPermission()) !== 'granted') return;
        // The SDK remembers that this browser was registered, and then `activate()` does nothing.
        // But the browser can lose what the registration stands on: the permission is reset, or
        // the site's data is cleared. So a registration the browser no longer backs is dropped
        // first, and `activate()` starts again: it asks for permission and subscribes afresh.
        if (!(await browserIsSubscribed())) {
          await client.push.deactivate().catch((error) => console.warn('[push] could not drop the old registration', error));
        }
        // Registers the service worker, asks for permission, and registers the browser with Ably.
        // It does nothing if someone else's bell has registered this browser already.
        await client.push.activate();
        if (!(await browserIsSubscribed())) {
          // The old registration could not be dropped. Forget it, so that a reload starts clean.
          forgetPushRegistration();
          throw new Error('the browser is not subscribed. Reload the page and try again');
        }
        storePushDeviceId((await client.getDevice()).id);
        setBell(clientId, true);
      } else if (setBell(clientId, false).length === 0) {
        // Nobody who uses this browser wants notifications now, so it need not be registered.
        storePushDeviceId(undefined);
        await client.push.deactivate();
      }
    })()
      .catch((error) => {
        console.error('[push]', error);
        if (turnOn) setBell(clientId, false);
        if (Notification.permission !== 'denied') {
          const message = error instanceof Error ? error.message : String(error);
          onError(
            // What Chromium says when the browser itself cannot subscribe with its push service.
            /push service/i.test(message)
              ? 'Notifications could not be turned on: this browser could not reach its push service. Brave needs "Use Google services for push messaging" turned on, and some Chromium builds have no push service at all.'
              : `Notifications could not be turned ${turnOn ? 'on' : 'off'}: ${message}`,
          );
        }
      })
      .finally(refresh);
  }, [client, clientId, state, onError, refresh]);

  return { state, deviceId, toggle };
}
