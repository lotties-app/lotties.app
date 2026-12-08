import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyAll,
  corpusTexts,
  hostileEntries,
  PHRASE_LOCALES,
  phraseDoc,
} from '../../test/voicePhraseLists';
import type { SpeechLocale } from '../numberWords';
import { applyPhrases } from './phraseGate';
import {
  serverDuplicate,
  serverEntryProblem,
  serverKey,
  voicePhraseRules,
  type ServerProblem,
  type VoicePhraseRules,
} from './phraseRules';
import { phraseKey } from './phraseWords';

/*
 * The exported voice phrase rules and their shared vectors (docs/design/53-voice-synonym-catalog.md section 4.1, task
 * V3): code/api/data/voice-phrase-rules.json (embedded by the API) and voicePhraseVectors.json (read by the C# tests
 * too) are the generator's output. Regenerate both after a change of the lexicons, the corpora, the wake data or the
 * command grammar with:
 *   WRITE_VOICE_PHRASE_RULES=1 npx vitest run src/voice/phrases/phraseRules.test.ts
 * The reference server check (`serverEntryProblem`) is checked against the phone's own checks (phraseGate.ts).
 */

const RULES_FILE = path.resolve(__dirname, '../../../../api/data/voice-phrase-rules.json');
const VECTORS_FILE = path.resolve(__dirname, 'voicePhraseVectors.json');
const WRITE = process.env.WRITE_VOICE_PHRASE_RULES === '1';

const RULES: VoicePhraseRules = voicePhraseRules();

const committed = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const asFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

interface EntryInput {
  phrase: string;
  intent: string;
  slots: Record<string, unknown>;
}

const BASE: Readonly<Record<SpeechLocale, EntryInput>> = {
  'pt-BR': { phrase: 'nanou', intent: 'sleep_start', slots: {} },
  en: { phrase: 'conked out', intent: 'sleep_start', slots: {} },
};
const READ: Readonly<Record<SpeechLocale, EntryInput>> = {
  'pt-BR': { phrase: 'cadê a mamá', intent: 'ask_last_feed', slots: {} },
  en: { phrase: 'whens the baba', intent: 'ask_last_feed', slots: {} },
};

/** Hand-picked entries of every kind, per language (the expectations are computed by the reference). */
const HAND: Readonly<Record<SpeechLocale, readonly EntryInput[]>> = {
  'pt-BR': [
    { phrase: 'fralda de caca', intent: 'diaper', slots: { diaper: 'dirty' } },
    { phrase: 'mamá de {amount}', intent: 'bottle', slots: { content: null } },
    { phrase: 'mamá de {amount} ml', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'quando foi a última mamá', intent: 'ask_last_feed', slots: {} },
    { phrase: 'quando foi a última mamá', intent: 'sleep_start', slots: {} },
    { phrase: 'cadê a caca', intent: 'ask_last_diaper', slots: { diaper: null } },
    { phrase: 'desfaz', intent: 'undo', slots: {} },
    { phrase: 'nanou', intent: 'constructor', slots: {} },
    { phrase: 'nanou', intent: 'log_medication', slots: {} },
    { phrase: 'nanou', intent: 'ask_medication_reminder', slots: {} },
    { phrase: 'nanou', intent: 'sleep_start', slots: { side: null } },
    { phrase: 'fralda de caca', intent: 'diaper', slots: {} },
    { phrase: 'fralda de caca', intent: 'diaper', slots: { diaper: 'green' } },
    { phrase: 'mamá de {amount}', intent: 'bottle', slots: { content: 'water' } },
    { phrase: 'mamá de {amount}', intent: 'bottle', slots: { content: null, side: null } },
    { phrase: 'Nanou', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou2', intent: 'sleep_start', slots: {} },
    { phrase: "nan'ou", intent: 'sleep_start', slots: {} },
    { phrase: 'na-nou', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou  bem', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou ', intent: 'sleep_start', slots: {} },
    { phrase: '', intent: 'sleep_start', slots: {} },
    { phrase: 'nanôu', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou bem bem bem bem bem bem bem bem', intent: 'sleep_start', slots: {} },
    { phrase: `nanou ${'a'.repeat(60)}`, intent: 'sleep_start', slots: {} },
    { phrase: 'mamá', intent: 'bottle', slots: { content: null } },
    { phrase: '{amount}', intent: 'bottle', slots: { content: null } },
    { phrase: 'mamá de {amount} {amount}', intent: 'bottle', slots: { content: null } },
    { phrase: 'nanou {amount}', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou ml', intent: 'sleep_start', slots: {} },
    { phrase: 'mamá de {amount} onças', intent: 'bottle', slots: { content: null } },
    { phrase: 'nanou dois', intent: 'sleep_start', slots: {} },
    { phrase: 'nanou um', intent: 'sleep_start', slots: {} },
    { phrase: 'fralda de cocô', intent: 'diaper', slots: { diaper: 'dirty' } },
    // A measure the bottle does not read, and what may follow the slot (design 53 section 2.4).
    { phrase: 'mamá de {amount} colheres', intent: 'bottle', slots: { content: null } },
    { phrase: 'mamá com {amount} medidas', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'mamá de {amount} bem cheia', intent: 'bottle', slots: { content: null } },
    { phrase: 'mamá de {amount} de fórmula', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'mamá de {amount} ml de fórmula', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'mamá de {amount} leite', intent: 'bottle', slots: { content: 'breast_milk' } },
    {
      phrase: 'mamá de {amount} de leite da mãe',
      intent: 'bottle',
      slots: { content: 'breast_milk' },
    },
    { phrase: 'mamá no copinho', intent: 'nursing_start', slots: { side: null } },
    // Undo said in other words, and another person.
    { phrase: 'cancela', intent: 'sleep_end', slots: {} },
    { phrase: 'esquece isso', intent: 'nursing_stop', slots: {} },
    { phrase: 'deixa pra lá', intent: 'sleep_end', slots: {} },
    { phrase: 'foi engano', intent: 'sleep_end', slots: {} },
    { phrase: 'errei', intent: 'nursing_stop', slots: {} },
    { phrase: 'a mãe dormiu', intent: 'sleep_start', slots: {} },
    { phrase: 'o bebê da vizinha fez caca', intent: 'diaper', slots: { diaper: 'dirty' } },
    { phrase: 'cadê a vovó', intent: 'ask_last_feed', slots: {} },
  ],
  en: [
    { phrase: 'stinky diaper', intent: 'diaper', slots: { diaper: 'dirty' } },
    { phrase: 'baba of {amount}', intent: 'bottle', slots: { content: null } },
    { phrase: 'baba of {amount} ounces', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'what about the poop', intent: 'ask_last_diaper', slots: { diaper: 'dirty' } },
    { phrase: 'what about the poop', intent: 'diaper', slots: { diaper: 'dirty' } },
    { phrase: 'didn t sleep', intent: 'sleep_start', slots: {} },
    { phrase: 'she s out cold', intent: 'sleep_start', slots: {} },
    { phrase: 'conked out', intent: 'undo', slots: {} },
    { phrase: 'Conked out', intent: 'sleep_start', slots: {} },
    { phrase: 'conked óut', intent: 'sleep_start', slots: {} },
    { phrase: 'conked out two', intent: 'sleep_start', slots: {} },
    { phrase: 'conked out one', intent: 'sleep_start', slots: {} },
    { phrase: 'conked out ml', intent: 'sleep_start', slots: {} },
    { phrase: 'the parking lot is full', intent: 'sleep_start', slots: {} },
    { phrase: 'formula {amount} scoops', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'baba of {amount} cups', intent: 'bottle', slots: { content: null } },
    { phrase: 'baba of {amount} big', intent: 'bottle', slots: { content: null } },
    { phrase: 'bottle of {amount}', intent: 'bottle', slots: { content: null } },
    { phrase: 'baba {amount} of formula', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'baba {amount} oz of formula', intent: 'bottle', slots: { content: 'formula' } },
    { phrase: 'baba {amount} breast milk', intent: 'bottle', slots: { content: 'breast_milk' } },
    { phrase: 'oops', intent: 'sleep_end', slots: {} },
    { phrase: 'wrong one', intent: 'nursing_stop', slots: {} },
    { phrase: 'grandma fell asleep', intent: 'sleep_start', slots: {} },
    { phrase: 'whens the baba for mommy', intent: 'ask_last_feed', slots: {} },
  ],
};

/** For every locked class, a phrase with its first word and one with its first sequence, as a write and a question. */
function lockedInputs(locale: SpeechLocale): EntryInput[] {
  const language = RULES.languages[locale];
  const letters = new Set(language.letters);
  const typable = (word: string) => word.length > 0 && [...word].every((c) => letters.has(c));
  const out: EntryInput[] = [];
  for (const cls of language.locked) {
    const word = cls.words.find(typable);
    const seq = cls.sequences.find((s) => s.every(typable));
    for (const parts of [word ? [word] : null, seq ?? null]) {
      if (parts === null) continue;
      out.push({ ...BASE[locale], phrase: `${BASE[locale].phrase} ${parts.join(' ')}` });
      out.push({ ...READ[locale], phrase: `${READ[locale].phrase} ${parts.join(' ')}` });
    }
  }
  for (const words of [language.numberWords.slice(0, 3), language.questionOpeners.slice(0, 3)]) {
    for (const word of words.filter(typable)) {
      out.push({ ...BASE[locale], phrase: `${word} ${BASE[locale].phrase}` });
      out.push({ ...READ[locale], phrase: `${word} ${READ[locale].phrase}` });
    }
  }
  return out;
}

/** Corpus sentences typed as phrases: the server's S5 must refuse them, as a write and as a question. */
function corpusInputs(locale: SpeechLocale): EntryInput[] {
  const language = RULES.languages[locale];
  const letters = new Set([...language.letters, ' ', '#']);
  return language.corpusKeys
    .filter((key) => [...key].every((c) => letters.has(c)))
    .filter((_, i) => i % 40 === 0)
    .flatMap((key) =>
      key.includes('#')
        ? [{ phrase: key.replace('#', '{amount}'), intent: 'bottle', slots: { content: null } }]
        : [
            { ...BASE[locale], phrase: key },
            { ...READ[locale], phrase: key },
          ],
    );
}

const KEY_INPUTS = [
  'Fralda de Cocô',
  'fralda  de   coco',
  ' nanou ',
  'mamá de {amount}',
  'MAMÁ DE {amount} ML',
  'cocô',
  'ação de graças',
  'Conked OUT',
  'já',
];

const DUPLICATE_INPUTS: readonly [SpeechLocale, string, string][] = [
  ['pt-BR', 'nanou', 'nanou'],
  ['pt-BR', 'nanou', 'nanôu'],
  ['pt-BR', 'nanou', 'nanou bem'],
  ['pt-BR', 'mamá de {amount}', 'mama de {amount} ml'],
  ['pt-BR', 'mamá de {amount} ml', 'mamá de {amount} ml'],
  ['pt-BR', 'mamá de {amount} ml', 'mamá de {amount} onças'],
  ['pt-BR', 'mamá de {amount}', 'mamá de {amount} de fórmula'],
  ['en', 'baba of {amount}', 'baba of {amount} ounces'],
  ['en', 'baba of {amount} ml', 'baba of {amount} ounces'],
  ['en', 'conked out', 'Conked out'],
];

function vectors() {
  const entries = PHRASE_LOCALES.flatMap((language) =>
    [...HAND[language], ...lockedInputs(language), ...corpusInputs(language)].map((input) => ({
      language,
      ...input,
      serverKey: serverKey(input.phrase, RULES.languages[language]),
      expect: serverEntryProblem(input, language, RULES),
    })),
  );
  return {
    _doc: 'Generated by code/web/src/voice/phrases/phraseRules.test.ts from the reference server checks (phraseRules.ts) over code/api/data/voice-phrase-rules.json; never edit by hand. Shared with the C# tests (docs/design/53-voice-synonym-catalog.md section 4.1). `keys`: phraseKey (NFC, lower case, split on spaces, NFD with the marks removed, {amount} -> #). `entries`: the first problem of S1 (intent, slots), S2 (phrase_form, phrase_length, amount_slot), S3 (locked_<class>) and S5 (corpus) in that order, or null; `serverKey` drops a unit right after #. `duplicates`: S4 between two entries of one language.',
    keys: KEY_INPUTS.map((phrase) => ({ phrase, key: phraseKey(phrase) })),
    entries,
    duplicates: DUPLICATE_INPUTS.map(([language, a, b]) => ({
      language,
      a,
      b,
      duplicate: serverDuplicate(a, b, language, RULES),
    })),
  };
}

describe('the exported files', () => {
  it('voice-phrase-rules.json is the generator output (the API embeds it)', () => {
    const generated = asFile(RULES);
    if (WRITE) writeFileSync(RULES_FILE, generated);
    expect(committed(RULES_FILE)).toBe(generated);
  });

  it('voicePhraseVectors.json is the generator output (the C# tests read it)', () => {
    const generated = asFile(vectors());
    if (WRITE) writeFileSync(VECTORS_FILE, generated);
    expect(committed(VECTORS_FILE)).toBe(generated);
  });

  it('holds normalized words only, sorted, and every intent of the registry', () => {
    for (const locale of PHRASE_LOCALES) {
      const language = RULES.languages[locale];
      const lists = [
        ...language.locked.flatMap((cls) => [cls.words, ...cls.sequences]),
        language.numberWords,
        language.unitWords,
        language.openers,
        language.questionOpeners,
      ];
      for (const list of lists) {
        for (const word of list) expect(word, locale).toMatch(/^[a-z0-9§ ]+$/);
      }
      for (const cls of language.locked) {
        expect([...cls.words].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(cls.words);
      }
      expect(language.corpusKeys.length).toBeGreaterThan(300);
      expect(language.baseGrammarPhrases).toBeGreaterThan(1000);
    }
    expect(Object.keys(RULES.intents)).not.toContain('undo');
  });

  it('has a vector for every server problem', () => {
    const seen = new Set(vectors().entries.map((e) => e.expect));
    const every: (ServerProblem | null)[] = [
      null,
      'intent',
      'slots',
      'phrase_form',
      'phrase_length',
      'amount_slot',
      'corpus',
      'locked_medicine',
      'locked_negation',
      'locked_delete',
      'locked_undo',
      'locked_wake',
      'locked_confirm',
      'locked_session',
      'locked_report',
      'locked_time',
      'locked_number',
      'locked_unit',
      'locked_question',
      'locked_person',
      'locked_measure',
    ];
    for (const problem of every) expect(seen, String(problem)).toContain(problem);
  });
});

describe('the reference server check agrees with the phone', () => {
  it("gives the phone's S1-S3 code for every vector entry, and keeps what the phone keeps", () => {
    for (const vector of vectors().entries) {
      const { language, phrase, intent, slots } = vector;
      const applied = applyPhrases(
        phraseDoc(language, [{ id: 'v', phrase, intent, slots, trusted: false }]),
        language,
        { checks: 'cheap' },
      );
      const phone = applied.dropped[0]?.code ?? null;
      const where = `${language} "${phrase}" ${intent}`;
      if (vector.expect === null || vector.expect === 'corpus') expect(phone, where).toBeNull();
      else expect(phone, where).toBe(vector.expect);
    }
  });

  it.each(PHRASE_LOCALES)(
    '%s: refuses every corpus sentence typed as a phrase that the phone refuses as corpus',
    (locale) => {
      const entries = hostileEntries(corpusTexts(locale));
      const byId = new Map(entries.map((e) => [e.id, e]));
      const { dropped } = applyAll(locale, entries);
      const hits = dropped.filter((d) => d.code === 'corpus');
      expect(hits.length).toBeGreaterThan(50);
      const missed = hits
        .map((d) => byId.get(d.id ?? '') as (typeof entries)[number])
        .filter((e) => serverEntryProblem(e, locale, RULES) !== 'corpus')
        .map((e) => `${e.intent}: ${e.phrase}`);
      expect(missed).toEqual([]);
    },
  );

  it('agrees on S4 with the phone for the duplicate vectors', () => {
    const entryOf = (id: string, phrase: string) =>
      phrase.includes('{amount}')
        ? { id, phrase, intent: 'bottle', slots: { content: null }, trusted: false }
        : { id, phrase, intent: 'sleep_start', slots: {}, trusted: false };
    for (const vector of vectors().duplicates) {
      const applied = applyPhrases(
        phraseDoc(vector.language, [entryOf('a', vector.a), entryOf('b', vector.b)]),
        vector.language,
        { checks: 'cheap' },
      );
      const codes = applied.dropped.map((d) => d.code);
      const where = `${vector.a} | ${vector.b}`;
      if (codes.some((code) => code !== 'duplicate')) continue;
      expect(codes.includes('duplicate'), where).toBe(vector.duplicate);
    }
  });
});
