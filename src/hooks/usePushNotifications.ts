import { useCallback, useEffect, useState } from 'react';
import type { PubSubClient } from '@ably/pubsub-device';
import { usePubSubClient } from '@ably/pubsub-device/react';
import { browserIsSubscribed, forgetPushRegistration, pushDeviceId, pushSupported, storePushDeviceId } from '../lib/push';

/** `blocked`: the person refused notifications in the browser, and only they can allow them again. */
export type PushState = 'unsupported' | 'off' | 'on' | 'blocked' | 'working';

function currentState(): PushState {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return pushDeviceId() && Notification.permission === 'granted' ? 'on' : 'off';
}

/**
 * Whether agents can send this browser push notifications, and the way to turn that on and off.
 * Turning it on asks for permission, so it has to be called from a press.
 */
export function usePushNotifications(onError: (message: string) => void): { state: PushState; toggle(): void } {
  const client = usePubSubClient() as PubSubClient;
  const [state, setState] = useState<PushState>(currentState);

  // Notifications look on, but the browser has dropped its subscription: they are off.
  useEffect(() => {
    if (currentState() !== 'on') return;
    let cancelled = false;
    browserIsSubscribed().then((subscribed) => {
      if (cancelled || subscribed) return;
      storePushDeviceId(undefined);
      setState(currentState());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Another tab of this browser turned notifications on or off.
  useEffect(() => {
    const onStorage = () => setState((previous) => (previous === 'working' ? previous : currentState()));
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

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
        await client.push.activate();
        if (!(await browserIsSubscribed())) {
          // The old registration could not be dropped. Forget it, so that a reload starts clean.
          forgetPushRegistration();
          throw new Error('the browser is not subscribed. Reload the page and try again');
        }
        storePushDeviceId((await client.getDevice()).id);
      } else {
        storePushDeviceId(undefined);
        await client.push.deactivate();
      }
    })()
      .catch((error) => {
        console.error('[push]', error);
        if (turnOn) storePushDeviceId(undefined);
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
      .finally(() => setState(currentState()));
  }, [client, state, onError]);

  return { state, toggle };
}
