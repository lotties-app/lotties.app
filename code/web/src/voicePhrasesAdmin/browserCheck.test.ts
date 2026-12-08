import { describe, expect, it } from 'vitest';
import { browserReport, checkDraftInBrowser, draftDocument, unknownWordsOf } from './browserCheck';
import type { DraftEntry } from './voicePhrasesApi';

const entry = (
  over: Partial<DraftEntry> & Pick<DraftEntry, 'id' | 'language' | 'phrase' | 'intent'>,
): DraftEntry => ({
  slots: {},
  trusted: false,
  version: 1,
  createdAt: '2026-12-08T12:00:00.000Z',
  updatedAt: '2026-12-08T12:00:00.000Z',
  state: 'new',
  ...over,
});

const KEPT_PT = entry({
  id: 'a',
  language: 'pt-BR',
  phrase: 'fralda de caca',
  intent: 'diaper',
  slots: { diaper: 'dirty' },
});
const KEPT_EN = entry({
  id: 'b',
  language: 'en',
  phrase: 'she pooped a ton',
  intent: 'diaper',
  slots: { diaper: 'dirty' },
});
const BARE_STOP = entry({
  id: 'c',
  language: 'pt-BR',
  phrase: 'lado esquerdo',
  intent: 'nursing_start',
  slots: { side: 'left' },
});
const MEDICINE = entry({
  id: 'd',
  language: 'pt-BR',
  phrase: 'dei o remédio',
  intent: 'sleep_start',
});

describe('the browser check of the draft', () => {
  it('writes the draft as the document a phone reads, per language', () => {
    const doc = draftDocument([KEPT_PT, KEPT_EN]);
    expect(doc.version).toBe(0);
    expect(doc.languages['pt-BR']).toEqual([
      {
        id: 'a',
        phrase: 'fralda de caca',
        intent: 'diaper',
        slots: { diaper: 'dirty' },
        trusted: false,
      },
    ]);
    expect(doc.languages.en).toHaveLength(1);
  });

  it('keeps the entries every check lets through and passes', () => {
    const check = checkDraftInBrowser('sha', [KEPT_PT, KEPT_EN], {
      'pt-BR': 'missing',
      en: 'missing',
    });
    expect(check.dropped).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.applied['pt-BR'].entries.map((e) => e.id)).toEqual(['a']);
    expect(check.applied.en.entries.map((e) => e.id)).toEqual(['b']);
    expect(check.vocabularyUnchecked).toEqual(['pt-BR', 'en']);
  });

  it('drops what rule T and the locked words refuse, with the code', () => {
    const check = checkDraftInBrowser('sha', [KEPT_PT, BARE_STOP, MEDICINE], {
      'pt-BR': 'missing',
      en: 'missing',
    });
    expect(check.ok).toBe(false);
    expect(check.dropped.map((d) => [d.id, d.code])).toEqual([
      ['c', 'not_teachable'],
      ['d', 'locked_medicine'],
    ]);
  });

  it('warns about words the model lacks, never blocking', () => {
    const words = new Set(['fralda', 'de']);
    expect(unknownWordsOf('mamá de {amount}', new Set(['de']))).toEqual(['mamá']);
    const check = checkDraftInBrowser('sha', [KEPT_PT], { 'pt-BR': words, en: 'missing' });
    expect(check.ok).toBe(true);
    expect(check.unknown).toEqual([{ entryId: 'a', language: 'pt-BR', words: ['caca'] }]);
    expect(check.vocabularyUnchecked).toEqual([]);
  });

  it('reports codes and ids only', () => {
    const check = checkDraftInBrowser('sha', [KEPT_PT, BARE_STOP], {
      'pt-BR': new Set(['fralda', 'de']),
      en: 'missing',
    });
    const report = browserReport(check);
    expect(report.ok).toBe(false);
    expect(report.bundle).toMatch(/^web-/);
    expect(report.warnings).toEqual([
      'drop pt-BR c not_teachable',
      'vocabulary pt-BR a caca',
      'vocabulary pt-BR c lado esquerdo',
    ]);
  });
});
