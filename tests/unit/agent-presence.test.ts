import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AgentSpace, createAgentPresence } from '../../worker/agent-presence';

function fakeSpace() {
  const calls: string[] = [];
  const space: AgentSpace = {
    enter: async (profile) => void calls.push(`enter:${String(profile.status)}`),
    updateProfileData: async (profile) => void calls.push(`update:${String(profile.status)}`),
    leave: async () => void calls.push('leave'),
    cursors: { set: async ({ position }) => void calls.push(`cursor:${position.x},${position.y}`) },
  };
  return { space, calls };
}

describe('agent presence', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const { space, calls } = fakeSpace();
    const names: string[] = [];
    const presence = createAgentPresence(undefined, {
      ttlMs: 1000,
      getSpace: async (name) => {
        names.push(name);
        return space;
      },
    });
    return { presence, calls, names };
  };

  it('enters the space named after the channel once, then only updates the status', async () => {
    const { presence, calls, names } = setup();
    await presence.enter('ai:canvas-1', 'thinking');
    await presence.enter('ai:canvas-1', 'writing');
    expect(names).toEqual(['ai:canvas-1']);
    expect(calls).toEqual(['enter:thinking', 'update:writing']);
  });

  it('leaves by itself when nothing refreshes it, so another worker ending the turn is enough', async () => {
    const { presence, calls } = setup();
    await presence.enter('ai:canvas-1', 'thinking');
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).not.toContain('leave');
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toContain('leave');
  });

  it('stays while activities keep touching it or moving the cursor', async () => {
    const { presence, calls } = setup();
    await presence.enter('ai:canvas-1', 'writing');
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(800);
      presence.touch('ai:canvas-1');
    }
    await vi.advanceTimersByTimeAsync(800);
    await presence.point('ai:canvas-1', { x: 10, y: 20 });
    await vi.advanceTimersByTimeAsync(800);
    expect(calls).toEqual(['enter:writing', 'cursor:10,20']);
  });

  it('leaves once, and ignores a canvas it never entered', async () => {
    const { presence, calls } = setup();
    await presence.leave('ai:other');
    await presence.point('ai:other', { x: 1, y: 1 });
    presence.touch('ai:other');
    await presence.enter('ai:canvas-1', 'thinking');
    await presence.leave('ai:canvas-1');
    await presence.leave('ai:canvas-1');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(['enter:thinking', 'leave']);
  });

  it('leaves every space when the worker shuts down', async () => {
    const { presence, calls } = setup();
    await presence.enter('ai:canvas-1', 'thinking');
    await presence.enter('ai:canvas-2', 'thinking');
    await presence.close();
    expect(calls.filter((call) => call === 'leave')).toHaveLength(2);
  });
});
