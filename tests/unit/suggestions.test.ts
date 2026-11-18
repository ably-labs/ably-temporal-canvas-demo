import { describe, expect, it } from 'vitest';
import { MAX_PROMPT_LENGTH, validatePrompt } from '../../shared/protocol.js';
import { STARTERS } from '../../shared/starters.js';
import {
  buildSuggestionPrompt,
  cleanTakenNames,
  MAX_SUGGESTED_JOB,
  MAX_SUGGESTED_NAME,
  parseSuggestions,
} from '../../shared/suggestions.js';

describe('starters', () => {
  it('offers the setups, each under its own id', () => {
    expect(STARTERS.map((starter) => starter.id)).toEqual([
      'noughts-and-crosses',
      'draughts',
      'chess',
      'hangman',
      'art-gallery',
      'towers-of-hanoi',
      'sort-by-colour',
    ]);
  });

  it.each(STARTERS)('$label fits in one request', (starter) => {
    expect(starter.prompt.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH);
    const prompt = validatePrompt({
      id: 'starter-0001',
      text: starter.prompt,
      target: { type: 'canvas' },
      user: { clientId: 'user-1', name: 'Tess' },
    });
    expect(prompt.text).toBe(starter.prompt);
  });
});

describe('agent suggestions', () => {
  const canvas = {
    background: '#f8fafc',
    shapes: [{ id: 'aaaa0001', kind: 'text' as const, x: 10, y: 10, width: 60, height: 90, color: '#ef4444', text: 'X', z: 1 }],
  };

  it('shows the model the canvas, the taken names and where the agent will stand', () => {
    const { system, prompt } = buildSuggestionPrompt({ canvas, takenNames: ['Pixel', 'Moss'], point: { x: 300.4, y: 200 } });
    expect(system).toContain('JSON array of 3 objects');
    expect(prompt).toContain('Names that are taken: Pixel, Moss.');
    expect(prompt).toContain('x 300, y 200');
    expect(prompt).toContain('"text":"X"');
  });

  it('says so when the canvas is empty', () => {
    const { prompt } = buildSuggestionPrompt({ canvas: { background: '#f8fafc', shapes: [] }, takenNames: [] });
    expect(prompt).toContain('No names are taken.');
    expect(prompt).toContain('The canvas is empty.');
  });

  it('reads suggestions out of an answer with text around the JSON', () => {
    const answer = 'Here you go:\n```json\n[{"name":"Nought","job":"Play O against me."},{"name":"Ref","job":"Keep  the\\nscore."}]\n```';
    expect(parseSuggestions(answer)).toEqual([
      { name: 'Nought', job: 'Play O against me.' },
      { name: 'Ref', job: 'Keep the score.' },
    ]);
  });

  it('drops taken and repeated names, unusable items and anything past three', () => {
    const answer = JSON.stringify([
      { name: 'pixel', job: 'Taken.' },
      { name: 'Ada', job: 'First.' },
      { name: 'ADA', job: 'Repeated.' },
      { name: '', job: 'No name.' },
      { name: 'Bo' },
      'nonsense',
      { name: 'Cy', job: 'Second.' },
      { name: 'Di', job: 'Third.' },
      { name: 'Ed', job: 'Fourth.' },
    ]);
    expect(parseSuggestions(answer, ['Pixel']).map((suggestion) => suggestion.name)).toEqual(['Ada', 'Cy', 'Di']);
  });

  it('cuts a long name and a long job', () => {
    const [suggestion] = parseSuggestions(JSON.stringify([{ name: 'N'.repeat(40), job: 'j'.repeat(500) }]));
    expect(suggestion.name).toHaveLength(MAX_SUGGESTED_NAME);
    expect(suggestion.job).toHaveLength(MAX_SUGGESTED_JOB);
  });

  it('returns nothing for an answer it cannot read', () => {
    expect(parseSuggestions('I cannot help with that.')).toEqual([]);
    expect(parseSuggestions('[{"name": "Ada", ')).toEqual([]);
    expect(parseSuggestions('{"name":"Ada","job":"x"}')).toEqual([]);
  });

  it('keeps only usable taken names from a request', () => {
    expect(cleanTakenNames(['Pixel', 3, '  Moss ', '', null])).toEqual(['Pixel', 'Moss']);
    expect(cleanTakenNames('Pixel')).toEqual([]);
  });
});
