/**
 * The agent feed's state: the turns to show, built from the stored conversation and then from
 * channel messages.
 *
 * Every action is idempotent. The channel rewind can deliver a message that the stored
 * conversation already accounts for, and applying it again must change nothing.
 */
import type { ActionEvent, PromptTarget, PromptUser, StoredConversation, TurnEvent } from '../../shared/protocol';

export interface Turn {
  id: string;
  user?: PromptUser;
  target?: PromptTarget;
  prompt?: string;
  /** The reply so far, across the turn's model steps. */
  reply: string;
  actions: ActionEvent[];
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
  /** The agent started this turn itself, on a change to the canvas. `prompt` says what it noticed. */
  trigger?: 'change';
}

export type FeedAction =
  | { type: 'prompt'; id: string; text: string; user?: PromptUser; target?: PromptTarget; trigger?: 'change' }
  | { type: 'step'; turnId: string; step: number; text: string }
  | { type: 'action'; event: ActionEvent }
  | { type: 'turn'; event: TurnEvent };

export interface FeedState {
  order: string[];
  turns: Record<string, Turn>;
  /** The text of each model step of each turn, by step index. */
  steps: Record<string, Record<number, string>>;
}

export const EMPTY_FEED: FeedState = { order: [], turns: {}, steps: {} };

const emptyTurn = (id: string): Turn => ({ id, reply: '', actions: [], status: 'pending' });

function joinSteps(steps: Record<number, string>): string {
  return Object.keys(steps)
    .map(Number)
    .sort((a, b) => a - b)
    .map((step) => (steps[step] ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

/** The feed for a conversation loaded from the workflow, before any channel message arrives. */
export function feedFromStored(conversation: StoredConversation): FeedState {
  const state: FeedState = { order: [], turns: {}, steps: {} };
  for (const stored of conversation.turns) {
    const steps: Record<number, string> = {};
    stored.replies.forEach((reply, step) => {
      if (reply) steps[step] = reply;
    });
    state.order.push(stored.id);
    state.steps[stored.id] = steps;
    state.turns[stored.id] = {
      id: stored.id,
      user: stored.user,
      target: stored.target,
      prompt: stored.prompt,
      reply: joinSteps(steps),
      actions: stored.actions,
      status: stored.status,
      error: stored.error,
      trigger: stored.trigger,
    };
  }
  return state;
}

export function reduceFeed(state: FeedState, action: FeedAction): FeedState {
  const id = action.type === 'prompt' ? action.id : action.type === 'step' ? action.turnId : action.event.turnId;
  const turn = state.turns[id] ?? emptyTurn(id);
  const order = state.turns[id] ? state.order : [...state.order, id];
  const finished = turn.status === 'completed' || turn.status === 'failed';
  let next: Turn = turn;
  let steps = state.steps;

  switch (action.type) {
    case 'prompt':
      next = {
        ...turn,
        prompt: action.text,
        user: action.user ?? turn.user,
        target: action.target ?? turn.target,
        trigger: action.trigger ?? turn.trigger,
      };
      break;
    case 'step': {
      // A step that restarts streams from empty. Never let that blank out a finished turn.
      if (finished && action.text.length < (state.steps[id]?.[action.step] ?? '').length) return state;
      const turnSteps = { ...state.steps[id], [action.step]: action.text };
      steps = { ...state.steps, [id]: turnSteps };
      next = { ...turn, reply: joinSteps(turnSteps), status: turn.status === 'pending' ? 'running' : turn.status };
      break;
    }
    case 'action':
      if (turn.actions.some((existing) => existing.toolCallId === action.event.toolCallId)) return state;
      next = { ...turn, actions: [...turn.actions, action.event] };
      break;
    case 'turn':
      // A replayed "started" must not reopen a turn that has finished.
      if (action.event.status === 'started') {
        if (turn.status !== 'pending') return state;
        next = { ...turn, status: 'running' };
      } else {
        next = { ...turn, status: action.event.status, error: action.event.error };
      }
      break;
  }
  return { order, turns: { ...state.turns, [id]: next }, steps };
}

export function turnsOf(state: FeedState): Turn[] {
  return state.order.map((id) => state.turns[id]);
}
