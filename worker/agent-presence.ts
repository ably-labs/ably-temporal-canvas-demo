/**
 * The agent's membership of a canvas's space, so it appears in the avatar stack and has a live
 * cursor like any other collaborator.
 *
 * Spaces membership belongs to a realtime connection, and the channel pool only publishes, so the
 * worker holds one extra realtime client for it. A member is removed only by the connection that
 * entered it, and Temporal can run each activity of a turn on a different worker. So a worker
 * never relies on being told to leave: every activity that works on a canvas enters or refreshes
 * the membership on its own worker, and each worker leaves by itself once none of its activities
 * has refreshed the membership for `ttlMs`. With several workers the agent can be in the space
 * more than once for a moment, under one client id, which clients show as one avatar.
 */
import { createSpacesClient, type SpacesClient } from '@ably/spaces';
import type { PubSubRealtimeClient } from '@ably/pubsub-server';
import { AGENT_NAME, spaceNameFor } from '../shared/config.js';

export type AgentStatus = 'thinking' | 'writing' | 'editing';

export interface AgentPresence {
  /** Enters the canvas's space, or updates the agent's status if it is already there. */
  enter(channelName: string, status: AgentStatus): Promise<void>;
  /** Keeps this worker's membership alive without a network call. Does nothing if it has none. */
  touch(channelName: string): void;
  /** Moves the agent's cursor. Does nothing if the agent is not in the space. */
  point(channelName: string, position: { x: number; y: number }): Promise<void>;
  leave(channelName: string): Promise<void>;
  close(): Promise<void>;
}

/** The part of a Spaces `Space` this module uses. */
export interface AgentSpace {
  enter(profileData: Record<string, unknown>): Promise<unknown>;
  updateProfileData(profileData: Record<string, unknown>): Promise<void>;
  leave(): Promise<void>;
  cursors: { set(cursor: { position: { x: number; y: number }; data?: Record<string, unknown> }): Promise<void> | void };
}

interface Entry {
  space: AgentSpace;
  timer: ReturnType<typeof setTimeout>;
}

export const DEFAULT_PRESENCE_TTL_MS = 15_000;

export interface AgentPresenceOptions {
  ttlMs?: number;
  /** Returns the space for a name. Defaults to the Spaces SDK on `client`. A test passes a fake. */
  getSpace?: (name: string) => Promise<AgentSpace>;
}

export function createAgentPresence(client: PubSubRealtimeClient | undefined, options: AgentPresenceOptions = {}): AgentPresence {
  const ttlMs = options.ttlMs ?? DEFAULT_PRESENCE_TTL_MS;
  let spaces: SpacesClient | undefined;
  const getSpace =
    options.getSpace ??
    ((name: string): Promise<AgentSpace> => {
      if (!client) throw new Error('createAgentPresence needs a realtime client or a getSpace option');
      spaces ??= createSpacesClient(client);
      return spaces.get(name);
    });
  const entries = new Map<string, Entry>();

  const profile = (status: AgentStatus) => ({ name: AGENT_NAME, kind: 'agent', status });

  const leave = async (channelName: string) => {
    const entry = entries.get(channelName);
    if (!entry) return;
    entries.delete(channelName);
    clearTimeout(entry.timer);
    await entry.space.leave();
  };

  const expireLater = (channelName: string) =>
    setTimeout(() => {
      leave(channelName).catch((error) => console.error(`[agent-presence] leave ${channelName} failed`, error));
    }, ttlMs);

  return {
    async enter(channelName, status) {
      const existing = entries.get(channelName);
      if (existing) {
        clearTimeout(existing.timer);
        existing.timer = expireLater(channelName);
        await existing.space.updateProfileData(profile(status));
        return;
      }
      const space = await getSpace(spaceNameFor(channelName));
      await space.enter(profile(status));
      entries.set(channelName, { space, timer: expireLater(channelName) });
    },

    touch(channelName) {
      const entry = entries.get(channelName);
      if (!entry) return;
      clearTimeout(entry.timer);
      entry.timer = expireLater(channelName);
    },

    async point(channelName, position) {
      const entry = entries.get(channelName);
      if (!entry) return;
      clearTimeout(entry.timer);
      entry.timer = expireLater(channelName);
      await entry.space.cursors.set({ position, data: { kind: 'agent' } });
    },

    leave,

    async close() {
      await Promise.allSettled([...entries.keys()].map((channelName) => leave(channelName)));
    },
  };
}
