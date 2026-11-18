/** Names and colours for new agents, and the channel an agent's chat is on. */
import { PALETTE } from '../../shared/canvas';
import { agentWorkflowId, channelNameFor } from '../../shared/config';

const NAMES = ['Pixel', 'Dot', 'Moss', 'Juno', 'Blip', 'Fern', 'Echo', 'Nova', 'Pip', 'Rune', 'Sol', 'Wren'];
const COLORS = PALETTE.slice(0, 8);

const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

/** A name no agent on the canvas has yet, if there is one left. */
export function suggestAgentName(taken: string[]): string {
  const free = NAMES.filter((name) => !taken.includes(name));
  return free.length > 0 ? pick(free) : `${pick(NAMES)} ${taken.length + 1}`;
}

export function suggestAgentColor(taken: string[]): string {
  const free = COLORS.filter((color) => !taken.includes(color));
  return pick(free.length > 0 ? free : COLORS);
}

export function newAgentId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 10);
}

/** An agent's chat is on its own channel, named after its workflow through the same template as the canvas. */
export function channelNameForAgent(canvasId: string, agentId: string): string {
  return channelNameFor(__CHANNEL_TEMPLATE__, agentWorkflowId(canvasId, agentId));
}
