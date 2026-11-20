/**
 * Watches a canvas's LiveObjects state, so the agents on the canvas hear about changes to it.
 *
 * A workflow cannot hold a subscription, so the watching is done by an activity of the canvas's
 * workflow, which lasts as long as there are agents on the canvas. This module is the part of that
 * activity that talks to Ably: one realtime connection for the worker, shared by the watches on
 * every canvas.
 */
import type { PubSubRealtimeClient, RealtimeChannel } from '@ably/pubsub-server';
import { parseCanvas } from '../shared/canvas.js';

export interface CanvasWatcher {
  /**
   * Calls `onChange` each time the shapes or the background of the canvas change. Changes to the
   * agents' own sprites, which their workflows make all the time, do not count.
   * Resolves once the watch is in place, with a function that ends it.
   */
  watch(canvasChannelName: string, onChange: () => void): Promise<() => void>;
}

interface Watched {
  channel: RealtimeChannel;
  watchers: number;
}

export function createCanvasWatcher(client: PubSubRealtimeClient): CanvasWatcher {
  const watched = new Map<string, Watched>();

  return {
    async watch(canvasChannelName, onChange) {
      let entry = watched.get(canvasChannelName);
      if (!entry) {
        // Objects only: the watcher has no use for the chat messages on the channel.
        entry = { channel: client.channels.get(canvasChannelName, { modes: ['OBJECT_SUBSCRIBE'] }), watchers: 0 };
        watched.set(canvasChannelName, entry);
      }
      entry.watchers += 1;
      const { channel } = entry;

      const root = await channel.object.get();
      // What an agent can care about: the shapes and the background, and nothing else on the object.
      const fingerprint = () => JSON.stringify(parseCanvas(root.compact()));
      let last = fingerprint();
      const subscription = root.subscribe(() => {
        const next = fingerprint();
        if (next === last) return;
        last = next;
        onChange();
      });

      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        subscription.unsubscribe();
        const current = watched.get(canvasChannelName);
        if (!current) return;
        current.watchers -= 1;
        if (current.watchers > 0) return;
        // No activity on this worker is watching the canvas any more.
        watched.delete(canvasChannelName);
        current.channel.detach().catch(() => undefined);
      };
    },
  };
}
