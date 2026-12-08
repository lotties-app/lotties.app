import { describe, expect, it } from 'vitest';
import { checkDraftInBrowser } from './browserCheck';
import { tryPhrase, type TryInput } from './tryPhrase';
import type { DraftEntry } from './voicePhrasesApi';

const entry = (
  over: Partial<DraftEntry> & Pick<DraftEntry, 'id' | 'language' | 'phrase' | 'intent'>,
): DraftEntry => ({
  slots: {},
  trusted: false,
  version: 1,
  createdAt: '2026-12-08T12:00:00.000Z',
  updatedAt: '2026-12-08T12:00:00.000Z',
  state: 'published',
  ...over,
});

const DRAFT = [
  entry({
    id: 'dirty',
    language: 'pt-BR',
    phrase: 'fralda de caca',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
  }),
  entry({
    id: 'ton',
    language: 'en',
    phrase: 'stinky nappy',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
    trusted: true,
  }),
];
const check = checkDraftInBrowser('sha', DRAFT, { 'pt-BR': 'missing', en: 'missing' });

const run = (over: Partial<TryInput> & Pick<TryInput, 'text'>) =>
  tryPhrase({
    language: 'pt-BR',
    mode: 'wake',
    units: 'metric',
    phrases: check.applied[over.language ?? 'pt-BR'],
    ...over,
  });

describe('try this phrase', () => {
  it('has the sample draft kept', () => {
    expect(check.ok).toBe(true);
  });

  it('reads a built-in command with the built-in parser', () => {
    const result = run({ text: 'lotties fralda de xixi' });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind === 'writes' || result.outcome.kind === 'asks').toBe(true);
  });

  it('reads a draft phrase after the wake word, and an untrusted one asks first', () => {
    const result = run({ text: 'lotties fralda de caca' });
    expect(result.phrase?.id).toBe('dirty');
    expect(result.outcome).toMatchObject({
      kind: 'asks',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
    expect(result.outcome.kind === 'asks' && result.outcome.reasons).toContain('added_phrase');
  });

  it('leaves an untrusted phrase that logs to the built-in refusal in tap and speak', () => {
    const result = run({ text: 'fralda de caca', mode: 'tap' });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind).toBe('refuses');
  });

  it('writes a trusted phrase in tap and speak', () => {
    const result = run({ text: 'stinky nappy', language: 'en', mode: 'tap' });
    expect(result.phrase?.id).toBe('ton');
    expect(result.outcome).toMatchObject({
      kind: 'writes',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
  });

  it('without the draft, the same words are refused', () => {
    const result = run({ text: 'lotties fralda de caca', phrases: null });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind).toBe('refuses');
  });

  it('answers a question and refuses a medicine whatever the list holds', () => {
    expect(run({ text: 'lotties quando foi a última mamada' }).outcome.kind).toBe('answers');
    expect(run({ text: 'lotties dei o remédio de febre' }).outcome).toMatchObject({
      kind: 'refuses',
    });
  });

  it('asks before a large bottle after the wake word', () => {
    const result = run({ text: 'lotties mamadeira de 400', units: 'metric' });
    expect(result.outcome).toMatchObject({ kind: 'asks', reasons: ['large_bottle'] });
  });
});
