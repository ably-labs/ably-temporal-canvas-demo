import { describe, expect, it } from 'vitest';
import { AGENT_MODELS, DEFAULT_MODEL, isAgentModel, modelChoices, modelLabel, resolveModelId } from '../../shared/models';
import { validateNewAgent } from '../../shared/protocol';

describe('agent models', () => {
  it('offers Anthropic models only, and the default is one of them', () => {
    expect(AGENT_MODELS.length).toBeGreaterThan(1);
    for (const model of AGENT_MODELS) expect(model.id).toMatch(/^anthropic\/claude-/);
    expect(isAgentModel(DEFAULT_MODEL)).toBe(true);
  });

  it('accepts only models on the list', () => {
    expect(isAgentModel('anthropic/claude-haiku-5.5')).toBe(true);
    for (const other of ['openai/gpt-5', 'anthropic/claude-made-up', 'claude-haiku-5.5', '', undefined, 7]) {
      expect(isAgentModel(other)).toBe(false);
    }
  });

  it('uses the chosen model when it is on the list, and the default otherwise', () => {
    expect(resolveModelId('anthropic/claude-haiku-5.5')).toBe('anthropic/claude-haiku-5.5');
    expect(resolveModelId('openai/gpt-5')).toBe(DEFAULT_MODEL);
    expect(resolveModelId(undefined)).toBe(DEFAULT_MODEL);
    expect(resolveModelId('', 'anthropic/claude-opus-5.5')).toBe('anthropic/claude-opus-5.5');
  });

  it('takes a configured default that is an Anthropic model, even off the list, and no other provider\'s', () => {
    expect(resolveModelId(undefined, 'anthropic/claude-opus-4.8')).toBe('anthropic/claude-opus-4.8');
    expect(resolveModelId(undefined, 'openai/gpt-5')).toBe(DEFAULT_MODEL);
    expect(resolveModelId(undefined, '  ')).toBe(DEFAULT_MODEL);
    // A chosen model still wins over the configured default.
    expect(resolveModelId('anthropic/claude-haiku-5.5', 'anthropic/claude-opus-4.8')).toBe('anthropic/claude-haiku-5.5');
  });

  it('lists the choices for a picker, with a configured default that is not on the list first', () => {
    expect(modelChoices().map((model) => model.id)).toEqual(AGENT_MODELS.map((model) => model.id));
    const withCustom = modelChoices('anthropic/claude-opus-4.8');
    expect(withCustom[0]).toEqual({ id: 'anthropic/claude-opus-4.8', label: 'claude-opus-4.8', hint: 'Configured default' });
    expect(withCustom).toHaveLength(AGENT_MODELS.length + 1);
  });

  it('labels a model for people', () => {
    expect(modelLabel('anthropic/claude-haiku-5.5')).toBe('Claude Haiku 5.5');
    expect(modelLabel('anthropic/claude-opus-4.8')).toBe('claude-opus-4.8');
  });

  it('keeps a new agent\'s model only if it is on the list', () => {
    const agent = { id: 'ab12cd34ef', name: 'Pixel', x: 1, y: 2, color: '#ef4444' };
    expect(validateNewAgent({ ...agent, model: 'anthropic/claude-haiku-5.5' }).model).toBe('anthropic/claude-haiku-5.5');
    expect(validateNewAgent({ ...agent, model: 'openai/gpt-5' })).not.toHaveProperty('model');
    expect(validateNewAgent(agent)).not.toHaveProperty('model');
  });
});
