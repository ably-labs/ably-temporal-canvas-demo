import { describe, expect, it } from 'vitest';
import { newerSerial, replyText, snapshotConversation, trimTurns } from '../../shared/conversation';
import type { ActionEvent, StoredConversation, StoredTurn } from '../../shared/protocol';
import { EMPTY_FEED, type FeedAction, feedFromStored, reduceFeed, turnsOf } from '../../src/lib/feed';

const action = (toolCallId: string, ok = true): ActionEvent => ({ turnId: 't1', toolCallId, tool: 'update_shape', ok, summary: `did ${toolCallId}` });

const turn = (overrides: Partial<StoredTurn> = {}): StoredTurn => ({
  id: 't1',
  user: { clientId: 'user-abc123', name: 'Tess' },
  target: { type: 'canvas' },
  prompt: 'make it red',
  replies: ['On it.', 'Done.'],
  actions: [action('call-1')],
  status: 'completed',
  ...overrides,
});

describe('newerSerial', () => {
  it('only moves forward', () => {
    expect(newerSerial(undefined, 'a@1-0')).toBe('a@1-0');
    expect(newerSerial('a@2-0', 'a@1-0')).toBe('a@2-0');
    expect(newerSerial('a@1-0', 'a@2-0')).toBe('a@2-0');
  });

  it('keeps the current serial when a publish returned none', () => {
    expect(newerSerial('a@1-0', undefined)).toBe('a@1-0');
    expect(newerSerial('a@1-0', null)).toBe('a@1-0');
    expect(newerSerial(undefined, undefined)).toBeUndefined();
  });
});

describe('stored turns', () => {
  it('joins the reply of each step, skipping steps with no text', () => {
    expect(replyText(turn({ replies: ['On it.', '', 'Done.'] }))).toBe('On it. Done.');
    const sparse: string[] = [];
    sparse[2] = 'Only the last step spoke.';
    expect(replyText(turn({ replies: sparse }))).toBe('Only the last step spoke.');
  });

  it('drops the oldest turns beyond the limit, but never one that is running', () => {
    const turns = [turn({ id: 'a', status: 'running' }), turn({ id: 'b' }), turn({ id: 'c' }), turn({ id: 'd' })];
    expect(trimTurns(turns, 2).map((t) => t.id)).toEqual(['a', 'c', 'd']);
    expect(trimTurns(turns, 10)).toBe(turns);
  });

  it('snapshots without sharing state with the original', () => {
    const original: StoredConversation = { serial: 's1', turns: [turn()] };
    const copy = snapshotConversation(original);
    original.turns[0].replies.push('more');
    original.turns[0].actions.push(action('call-2'));
    expect(copy).toEqual({ serial: 's1', turns: [turn()] });
  });
});

describe('feed', () => {
  const apply = (state: ReturnType<typeof feedFromStored>, ...actions: FeedAction[]) => actions.reduce(reduceFeed, state);

  it('shows the stored conversation before any channel message arrives', () => {
    const [shown] = turnsOf(feedFromStored({ serial: 's1', turns: [turn()] }));
    expect(shown).toMatchObject({ prompt: 'make it red', reply: 'On it. Done.', status: 'completed', user: { name: 'Tess' } });
    expect(shown.actions).toHaveLength(1);
  });

  it('changes nothing when the rewind replays messages the stored turn already has', () => {
    const stored = feedFromStored({ turns: [turn()] });
    const replayed = apply(
      stored,
      { type: 'turn', event: { turnId: 't1', status: 'started' } },
      { type: 'prompt', id: 't1', text: 'make it red' },
      { type: 'action', event: action('call-1') },
      { type: 'step', turnId: 't1', step: 1, text: '' },
      { type: 'step', turnId: 't1', step: 1, text: 'Done.' },
      { type: 'turn', event: { turnId: 't1', status: 'completed' } },
    );
    expect(turnsOf(replayed)).toEqual(turnsOf(stored));
  });

  it('continues a turn that was running when the conversation was loaded', () => {
    const stored = feedFromStored({ turns: [turn({ replies: ['On it.'], actions: [], status: 'running' })] });
    const [shown] = turnsOf(
      apply(
        stored,
        { type: 'action', event: action('call-1') },
        { type: 'step', turnId: 't1', step: 1, text: 'Nearly' },
        { type: 'step', turnId: 't1', step: 1, text: 'Nearly done.' },
        { type: 'turn', event: { turnId: 't1', status: 'completed' } },
      ),
    );
    expect(shown).toMatchObject({ reply: 'On it. Nearly done.', status: 'completed' });
    expect(shown.actions).toHaveLength(1);
  });

  it('builds a turn from live messages alone, in the order turns started', () => {
    const state = apply(
      EMPTY_FEED,
      { type: 'prompt', id: 'local', text: 'typed here', user: { clientId: 'user-me', name: 'Me' }, target: { type: 'canvas' } },
      { type: 'turn', event: { turnId: 'other', status: 'started' } },
      { type: 'prompt', id: 'other', text: 'from someone else' },
      { type: 'step', turnId: 'local', step: 0, text: 'Hello' },
      { type: 'turn', event: { turnId: 'other', status: 'failed', error: 'boom' } },
    );
    expect(turnsOf(state).map((t) => [t.id, t.status, t.reply, t.error])).toEqual([
      ['local', 'running', 'Hello', undefined],
      ['other', 'failed', '', 'boom'],
    ]);
  });
});
