/**
 * The stored conversation: what the workflow keeps, and how a serial moves.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import type { StoredConversation, StoredTurn } from './protocol.js';

/** How many turns the workflow keeps. Older turns are still on the channel, for its retention period. */
export const MAX_STORED_TURNS = 50;

/**
 * The newer of two channel serials. Serials sort as strings, and the stored serial only moves
 * forward, so a late result for an earlier message cannot move it back.
 */
export function newerSerial(current: string | undefined, candidate: string | null | undefined): string | undefined {
  if (!candidate) return current;
  return current === undefined || candidate > current ? candidate : current;
}

/** Drops the oldest turns beyond the limit. A turn that is still running is never dropped. */
export function trimTurns(turns: StoredTurn[], limit = MAX_STORED_TURNS): StoredTurn[] {
  if (turns.length <= limit) return turns;
  return turns.filter((turn, index) => index >= turns.length - limit || turn.status === 'running');
}

export function replyText(turn: Pick<StoredTurn, 'replies'>): string {
  return turn.replies
    .map((reply) => (reply ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

export const EMPTY_CONVERSATION: StoredConversation = { turns: [] };

/** A deep copy, so a query result or a continue-as-new input does not alias live workflow state. */
export function snapshotConversation(conversation: StoredConversation): StoredConversation {
  return {
    serial: conversation.serial,
    turns: conversation.turns.map((turn) => ({
      ...turn,
      user: { ...turn.user },
      target: { ...turn.target },
      replies: [...turn.replies],
      actions: turn.actions.map((action) => ({ ...action })),
    })),
  };
}
