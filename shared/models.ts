/**
 * The models an agent can use. They are Anthropic models only, by their ids on the Vercel AI Gateway.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */

export interface AgentModel {
  id: string;
  label: string;
  /** What the model is good for, in a few words. */
  hint: string;
}

export const AGENT_MODELS: readonly AgentModel[] = [
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', hint: 'Fastest' },
  { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5', hint: 'Balanced' },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', hint: 'Balanced, newer' },
  { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', hint: 'More capable' },
  { id: 'anthropic/claude-fable-5.2', label: 'Claude Fable 5.2', hint: 'Most capable' },
];

/** The model an agent uses when nobody has chosen one and AGENT_MODEL is not set. */
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-4.5';

const ANTHROPIC_MODEL = /^anthropic\/claude-[a-z0-9.-]+$/;

/** Whether the id is one a person may choose for an agent. */
export function isAgentModel(id: unknown): id is string {
  return typeof id === 'string' && AGENT_MODELS.some((model) => model.id === id);
}

/**
 * The model to call: the one chosen for the agent if it is on the list, or else the default.
 * The default comes from configuration, so it may be an Anthropic model that is not on the list,
 * but never another provider's.
 */
export function resolveModelId(requested: unknown, configuredDefault?: string): string {
  if (isAgentModel(requested)) return requested;
  const fallback = configuredDefault?.trim();
  return fallback && ANTHROPIC_MODEL.test(fallback) ? fallback : DEFAULT_MODEL;
}

/** The models to offer in a picker: the list, with the configured default added if it is not on it. */
export function modelChoices(configuredDefault?: string): AgentModel[] {
  const fallback = resolveModelId(undefined, configuredDefault);
  if (AGENT_MODELS.some((model) => model.id === fallback)) return [...AGENT_MODELS];
  return [{ id: fallback, label: fallback.replace(/^anthropic\//, ''), hint: 'Configured default' }, ...AGENT_MODELS];
}

export function modelLabel(id: string): string {
  return AGENT_MODELS.find((model) => model.id === id)?.label ?? id.replace(/^anthropic\//, '');
}
