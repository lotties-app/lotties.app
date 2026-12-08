import { describe, expect, it } from 'vitest';
import { COMMAND_GRAMMAR_MAX_PHRASES, commandGrammarPhrases } from '../../handsFree/commandGrammar';
import { WAKE_CONFIGS } from '../../handsFree/wakeConfig';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { stripWakeForm } from '../../handsFree/wakeParser';
import wakeVectors from '../../handsFree/wakeCommandVectors.json';
import englishVectors from '../../handsFree/wakeEnglishVectors.json';
import { parseCommandStrict } from '../strictParser';
import type { SpeechLocale } from '../numberWords';
import { PHRASE_LIMITS, type RawPhraseDocument } from './phraseFormat';
import { PHRASE_INTENTS, type PhraseIntent, type PhraseSlots } from './phraseIntents';
import {
  AMOUNT_GRAMMAR_PHRASES,
  applyPhrases,
  isTeachable,
  phraseReading,
  ruleTProblem,
  TEACHABLE_READ_REASONS,
  TEACHABLE_WRITE_REASONS,
  wakeForms,
  type AppliedPhrases,
} from './phraseGate';

/*
 * Rule T, the teachable reasons, applyPhrases (S1-S6, P1) and phraseReading (docs/design/53-voice-synonym-catalog.md
 * sections 2.5, 4.1 and 4.2). The teachable reasons of section 2.5 were unverified (section 10): they are pinned here
 * over real phrases a family would teach.
 */

let ids = 0;
const entry = (
  phrase: string,
  intent: string,
  slots: Record<string, unknown> = {},
  trusted = false,
) => ({ id: `e${(ids += 1)}`, phrase, intent, slots, trusted });

const doc = (languages: Record<string, unknown[]>, version = 3): RawPhraseDocument => ({
  format: 'lotties-voice-phrases',
  schema: 1,
  version,
  publishedAt: '2026-12-20T14:03:00Z',
  languages,
});

const ruleT = (
  phrase: string,
  intent: PhraseIntent,
  slots: PhraseSlots = {},
  locale: SpeechLocale = 'pt-BR',
) => ruleTProblem(phrase, intent, slots, locale);

describe('the teachable reasons, pinned over real phrases', () => {
  it('is the list of design 53 section 2.5', () => {
    expect([...TEACHABLE_WRITE_REASONS].sort()).toEqual([
      'diaper_kind',
      'no_intent',
      'stray_number',
      'unknown_word',
    ]);
    expect([...TEACHABLE_READ_REASONS].sort()).toEqual([
      'diaper_kind',
      'no_intent',
      'question',
      'stray_number',
      'unknown_word',
    ]);
  });

  // Each row: a phrase a family would teach, the strict reason the parser gives it today, and that rule T keeps it.
  it.each([
    ['pt-BR', 'nanou', 'sleep_start', {}, 'no_intent'],
    ['pt-BR', 'neném nanou', 'sleep_start', {}, 'no_intent'],
    ['pt-BR', 'abriu os olhos', 'sleep_end', {}, 'no_intent'],
    ['pt-BR', 'soltou o tetê', 'nursing_stop', {}, 'no_intent'],
    ['pt-BR', 'tetê no esquerdo', 'nursing_start', { side: 'left' }, 'no_intent'],
    ['pt-BR', 'segura a mamada', 'pause', { target: 'nursing' }, 'no_intent'],
    ['pt-BR', 'mamá de {amount}', 'bottle', { content: null }, 'no_intent'],
    ['pt-BR', 'cadê a mamá', 'ask_last_feed', {}, 'no_intent'],
    ['pt-BR', 'dormiu no berço', 'sleep_start', {}, 'unknown_word'],
    ['pt-BR', 'mamá no peito esquerdo', 'nursing_start', { side: 'left' }, 'unknown_word'],
    ['pt-BR', 'fralda de caca', 'diaper', { diaper: 'dirty' }, 'diaper_kind'],
    ['pt-BR', 'fralda cagada', 'diaper', { diaper: 'dirty' }, 'diaper_kind'],
    ['pt-BR', 'quando foi a última mamá', 'ask_last_feed', {}, 'question'],
    ['en', 'conked out', 'sleep_start', {}, 'no_intent'],
    ['en', 'latched on the left', 'nursing_start', { side: 'left' }, 'no_intent'],
    ['en', 'hold the feed', 'pause', { target: 'nursing' }, 'no_intent'],
    ['en', 'up from her nap', 'sleep_end', {}, 'no_intent'],
    ['en', 'baba of {amount}', 'bottle', { content: null }, 'no_intent'],
    ['en', 'poopy pants', 'diaper', { diaper: 'dirty' }, 'unknown_word'],
    ['en', 'stinky diaper', 'diaper', { diaper: 'dirty' }, 'diaper_kind'],
    ['en', 'what about the poop', 'ask_last_diaper', { diaper: 'dirty' }, 'question'],
  ] as const)('%s "%s" -> %s: today %s, kept', (locale, phrase, intent, slots, reason) => {
    const text = phrase.replace('{amount}', '120');
    expect(parseCommandStrict(text, { locale, units: 'metric' })).toEqual({
      outcome: 'not_understood',
      reason,
    });
    expect(ruleT(phrase, intent, slots, locale)).toBeNull();
  });

  it('never keeps a phrase through stray_number: its amount said with a unit is a conflict', () => {
    // "fralda de 120" is a stray number today, but "fralda de 90 ml" names a bottle and a diaper.
    expect(parseCommandStrict('fralda de 120', { locale: 'pt-BR', units: 'metric' })).toEqual({
      outcome: 'not_understood',
      reason: 'stray_number',
    });
    expect(ruleT('fralda de {amount}', 'bottle', { content: null })).toEqual({
      code: 'not_teachable',
      detail: 'strict: not_understood conflict (fralda de 90 ml)',
    });
    expect(ruleT('diaper of {amount}', 'bottle', { content: null }, 'en')?.code).toBe(
      'not_teachable',
    );
  });

  // Every other reason is final: phrases whose refusal is deliberate.
  it.each([
    ['pt-BR', 'pronto', 'sleep_end', {}, 'no_running'],
    ['pt-BR', 'lado esquerdo', 'nursing_start', { side: 'left' }, 'side_alone'],
    ['pt-BR', 'ela tá dormindo', 'ask_last_sleep', {}, 'state'],
    ['pt-BR', 'de fralda cagada', 'diaper', { diaper: 'dirty' }, 'fragment'],
    ['pt-BR', 'bebeu {amount}', 'bottle', { content: null }, 'bottle_word'],
    ['pt-BR', 'pausa o neném', 'pause', { target: null }, 'pause_alone'],
    ['pt-BR', 'fralda de xixi', 'diaper', { diaper: 'wet' }, 'diaper'],
    ['pt-BR', 'mamadeira de {amount}', 'bottle', { content: null }, 'bottle'],
    ['en', 'she is out', 'sleep_start', {}, 'state'],
    ['en', 'a {amount} bottle', 'bottle', { content: null }, 'count'],
    ['en', 'when did she last eat', 'ask_last_feed', {}, 'ask_last_feed'],
  ] as const)('%s "%s" -> %s is not teachable (%s)', (locale, phrase, intent, slots, said) => {
    const problem = ruleT(phrase, intent, slots, locale);
    expect(problem?.code).toBe('not_teachable');
    expect(problem?.detail).toContain(said);
  });

  it.each([
    ['question', 'sleep_start', false],
    ['question', 'ask_last_feed', true],
    ['medication', 'ask_last_feed', false],
    ['negation', 'sleep_start', false],
    ['delete', 'diaper', false],
    ['undo_alone', 'sleep_end', false],
    ['time', 'sleep_start', false],
    ['report', 'diaper', false],
    ['state', 'ask_last_sleep', false],
    ['fragment', 'diaper', false],
    ['cut_short', 'bottle', false],
    ['count', 'bottle', false],
    ['bare_stop', 'sleep_end', false],
    ['no_running', 'nursing_stop', false],
    ['side_alone', 'nursing_start', false],
    ['conflict', 'diaper', false],
    ['bottle_word', 'bottle', false],
    ['pause_alone', 'pause', false],
    ['alternatives_disagree', 'sleep_start', false],
    ['empty', 'sleep_start', false],
    ['instruction', 'diaper', false],
    ['may_be_question', 'sleep_start', false],
    ['no_intent', 'ask_last_sleep', true],
    ['diaper_kind', 'diaper', true],
  ] as const)('isTeachable(%s, %s) -> %s', (reason, intent, teachable) => {
    expect(isTeachable(reason, intent)).toBe(teachable);
  });
});

describe('rule T (teach, never change)', () => {
  it('gives the examples of design 53 section 2.5 point 3', () => {
    expect(ruleT('pronto', 'sleep_end')?.code).toBe('not_teachable');
    expect(ruleT('lado esquerdo', 'nursing_start', { side: 'left' })?.code).toBe('not_teachable');
    expect(ruleT('dormiu no berço', 'sleep_start')).toBeNull();
  });

  it('refuses an entry whose command differs from what the parser v0 reads', () => {
    expect(ruleT('fez xixi e caca', 'diaper', { diaper: 'both' })).toEqual({
      code: 'changes_command',
      detail: 'v0: command diaper (fez xixi e caca)',
    });
    expect(ruleT('mamá no peito esquerdo', 'nursing_start', { side: 'right' })?.code).toBe(
      'changes_command',
    );
    expect(ruleT('dormiu no berço', 'sleep_end')?.code).toBe('changes_command');
    expect(ruleT('mamá de {amount} de fórmula', 'bottle', { content: 'breast_milk' })?.code).toBe(
      'changes_command',
    );
    expect(ruleT('mamá de {amount} de fórmula', 'bottle', { content: 'formula' })).toBeNull();
  });

  it('reads the phrase with every running timer: a stop the parser reads with a timer is refused', () => {
    // "pronto" alone: no_running with nothing running, a bare stop with one running.
    expect(ruleT('pronto', 'nursing_stop')?.detail).toMatch(/no_running|bare_stop/);
  });

  it('refuses a phrase that can never be heard as written', () => {
    // "um" right before the number is read as part of it.
    expect(ruleT('mamá de um {amount}', 'bottle', { content: null })?.code).toBe('never_matches');
  });

  it('reads tap and speak as it hears ("madeira de" + a number is a bottle there)', () => {
    expect(ruleT('madeira de {amount}', 'bottle', { content: null })?.detail).toMatch(
      /^tap: command bottle/,
    );
  });

  it('strips every wake form of the vector files the way the wake parser does', () => {
    for (const locale of ['pt-BR', 'en'] as const) {
      const wake = committedWakeWords(locale).wake;
      const phrase = locale === 'pt-BR' ? 'fralda de caca' : 'stinky diaper';
      const ours = new Set(
        wakeForms(locale).map((form) => stripWakeForm(`${form}${phrase}`, locale, wake).rest),
      );
      const prefixes = locale === 'pt-BR' ? wakeVectors.prefixes['pt-BR'] : englishVectors.prefixes;
      for (const prefix of prefixes) {
        expect(ours, prefix).toContain(stripWakeForm(`${prefix}${phrase}`, locale, wake).rest);
      }
    }
  });
});

describe('applyPhrases', () => {
  it('keeps the entries of the example document (design 53 section 3.2)', () => {
    const applied = applyPhrases(
      doc({
        'pt-BR': [
          entry('fralda de caca', 'diaper', { diaper: 'dirty' }),
          entry('mamá de {amount}', 'bottle', { content: null }),
          entry('quando foi a última mamá', 'ask_last_feed', {}, true),
        ],
        en: [entry('stinky diaper', 'diaper', { diaper: 'dirty' })],
      }),
      'pt-BR',
    );
    expect(applied.version).toBe(3);
    expect(applied.dropped).toEqual([]);
    expect(applied.entries.map((e) => [e.phrase, e.intent, e.writes, e.trusted])).toEqual([
      ['fralda de caca', 'diaper', true, false],
      ['mamá de {amount}', 'bottle', true, false],
      ['quando foi a última mamá', 'ask_last_feed', false, true],
    ]);
  });

  it('drops only the entry that fails, with its code', () => {
    const list = [
      'not an entry',
      entry('desfaz', 'undo'),
      entry('dei o remédio', 'log_medication'),
      entry('o remédio', 'ask_medication_reminder'),
      entry('nanou', 'sleep_start', { side: null }),
      entry('Nanou', 'sleep_start'),
      entry('nanou', 'bottle', { content: null }),
      entry('nanou a dipirona', 'sleep_start'),
      entry('nanou', 'sleep_start'),
      entry('nanôu', 'sleep_start'),
      entry('mamá de {amount}', 'bottle', { content: null }),
      entry('mamá de {amount} ml', 'bottle', { content: null }),
      entry('o bebê da novela dormiu', 'sleep_start'),
      entry('pausa o neném', 'pause', { target: null }),
      entry('fez xixi e caca', 'diaper', { diaper: 'both' }),
      entry('mamá de um {amount}', 'bottle', { content: null }),
    ];
    const applied = applyPhrases(doc({ 'pt-BR': list }), 'pt-BR');
    expect(applied.entries.map((e) => e.phrase)).toEqual(['nanou', 'mamá de {amount}']);
    expect(applied.dropped.map((d) => [d.index, d.code])).toEqual([
      [0, 'entry_shape'],
      [1, 'intent'],
      [2, 'intent'],
      [3, 'intent'],
      [4, 'slots'],
      [5, 'phrase_form'],
      [6, 'amount_slot'],
      [7, 'locked_medicine'],
      [9, 'duplicate'],
      [11, 'duplicate'],
      [12, 'corpus'],
      [13, 'not_teachable'],
      [14, 'changes_command'],
      [15, 'never_matches'],
    ]);
    expect(applied.dropped.find((d) => d.code === 'corpus')?.detail).toBe('tv_lotes-21');
  });

  it('drops a repeated id', () => {
    const first = entry('nanou', 'sleep_start');
    const applied = applyPhrases(
      doc({ 'pt-BR': [first, { ...first, phrase: 'apagou' }] }),
      'pt-BR',
    );
    expect(applied.dropped).toEqual([{ id: first.id, index: 1, code: 'duplicate_id' }]);
  });

  it('reads only the language asked for', () => {
    const document = doc({
      'pt-BR': [entry('nanou', 'sleep_start')],
      en: [entry('conked out', 'sleep_start')],
    });
    expect(applyPhrases(document, 'en').entries.map((e) => e.phrase)).toEqual(['conked out']);
    expect(applyPhrases(doc({}), 'en').entries).toEqual([]);
  });

  it('keeps at most 4 {amount} phrases per language', () => {
    const amounts = ['mamá', 'mamazinha', 'tetê', 'leitinho', 'naná'].map((word) =>
      entry(`${word} de {amount}`, 'bottle', { content: null }),
    );
    const applied = applyPhrases(doc({ 'pt-BR': amounts }), 'pt-BR');
    expect(applied.entries).toHaveLength(PHRASE_LIMITS.amountPerLanguage);
    expect(applied.dropped.map((d) => [d.index, d.code])).toEqual([[4, 'limit_amount']]);
  });

  it('keeps at most 200 entries per language', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const word = (n: number) => `x${letters[Math.floor(n / 26) % 26]}${letters[n % 26]}`;
    const many = Array.from({ length: 205 }, (_, n) => entry(`nanou ${word(n)}`, 'sleep_start'));
    const applied = applyPhrases(doc({ 'pt-BR': many }), 'pt-BR', { checks: 'cheap' });
    expect(applied.entries).toHaveLength(PHRASE_LIMITS.entriesPerLanguage);
    expect(applied.dropped.map((d) => d.code)).toEqual(Array(5).fill('limit_entries'));
  });

  it('stays under the grammar cap with the largest list the limits allow', () => {
    for (const locale of ['pt-BR', 'en'] as const) {
      const base = commandGrammarPhrases(WAKE_CONFIGS[locale]).length;
      const most =
        base +
        (PHRASE_LIMITS.entriesPerLanguage - PHRASE_LIMITS.amountPerLanguage) +
        PHRASE_LIMITS.amountPerLanguage * AMOUNT_GRAMMAR_PHRASES;
      expect(most).toBeLessThanOrEqual(COMMAND_GRAMMAR_MAX_PHRASES);
    }
  });

  it('runs only S1-S4 and S6 with cheap checks (a list the page already checked in full)', () => {
    const document = doc({
      'pt-BR': [entry('pronto', 'sleep_end'), entry('o bebê da novela dormiu', 'sleep_start')],
    });
    expect(applyPhrases(document, 'pt-BR').entries).toEqual([]);
    expect(applyPhrases(document, 'pt-BR', { checks: 'cheap' }).entries).toHaveLength(2);
    const locked = doc({
      'pt-BR': [entry('nanou com dipirona', 'sleep_start'), entry('nanou', 'undo')],
    });
    expect(applyPhrases(locked, 'pt-BR', { checks: 'cheap' }).entries).toEqual([]);
  });

  it('applies 200 entries within a phone budget', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const many = Array.from({ length: 196 }, (_, n) =>
      entry(`nanou ${letters[Math.floor(n / 26)]}${letters[n % 26]}zz`, 'sleep_start'),
    );
    const amounts = ['mamá', 'mamazinha', 'tetê', 'leitinho'].map((w) =>
      entry(`${w} de {amount}`, 'bottle', { content: null }),
    );
    const started = performance.now();
    const applied = applyPhrases(doc({ 'pt-BR': [...many, ...amounts] }), 'pt-BR');
    const ms = performance.now() - started;
    expect(applied.entries).toHaveLength(200);
    // Measured about 0.3 s on a desktop; a phone is slower, once per version and app build (design 53 section 5.1).
    expect(ms).toBeLessThan(5000);
  });
});

describe('phraseReading', () => {
  const applied: AppliedPhrases = applyPhrases(
    doc({
      'pt-BR': [
        entry('fralda de caca', 'diaper', { diaper: 'dirty' }),
        entry('nanou', 'sleep_start', {}, true),
        entry('mamá de {amount}', 'bottle', { content: null }),
        entry('quando foi a última mamá', 'ask_last_feed'),
      ],
    }),
    'pt-BR',
  );
  const ctx = { locale: 'pt-BR' as const, units: 'metric' as const };
  const read = (
    text: string,
    reason = 'no_intent',
    context: { locale: SpeechLocale; units: 'metric' | 'us' } = ctx,
  ) => phraseReading(text, { outcome: 'not_understood', reason }, applied, context);

  it('reads a matched phrase; an untrusted one that writes is tier B added_phrase', () => {
    const dirty = read('Fralda de caca.', 'diaper_kind');
    expect(dirty?.result).toEqual({
      outcome: 'command',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
    expect(dirty?.addedPhrase).toBe(true);
    expect(read('nanou')?.addedPhrase).toBe(false);
    expect(read('quando foi a última mamá?', 'question')?.result).toEqual({
      outcome: 'command',
      command: { kind: 'ask_last_feed' },
    });
    expect(read('quando foi a última mamá', 'question')?.addedPhrase).toBe(false);
  });

  it('reads the amount by the built-in rules', () => {
    expect(read('mamá de 120 ml')?.result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 120, content: null },
    });
    expect(read('mamá de 4', 'no_intent', { locale: 'pt-BR', units: 'us' })?.result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 118, content: null },
    });
    expect(read('mamá de 900')?.result).toEqual({ outcome: 'out_of_range', amountMl: 900 });
  });

  it('never reads a write said with a question mark', () => {
    expect(read('nanou?')).toBeNull();
    expect(read('fralda de caca?', 'diaper_kind')).toBeNull();
  });

  it('reads only after a teachable refusal of the built-in reading', () => {
    expect(phraseReading('nanou', { outcome: 'command' }, applied, ctx)).toBeNull();
    expect(phraseReading('nanou', { outcome: 'needs_amount' }, applied, ctx)).toBeNull();
    for (const reason of [
      'medication',
      'negation',
      'delete',
      'undo_alone',
      'bare_stop',
      'state',
      'time',
      'report',
    ]) {
      expect(read('nanou', reason), reason).toBeNull();
    }
    // A question is teachable only for a question phrase.
    expect(read('nanou', 'question')).toBeNull();
  });

  it('refuses a medicine, a negation, delete or undo before any phrase is tried', () => {
    for (const text of ['dei o remédio', 'não nanou', 'apaga a fralda', 'desfazer']) {
      expect(read(text), text).toBeNull();
    }
  });

  it('matches exactly: nothing before, between or after', () => {
    expect(read('ela nanou')).toBeNull();
    expect(read('nanou agora')).toBeNull();
    expect(read('mamá de 120 de fórmula')).toBeNull();
  });

  it('reads nothing without a list, in another language, or with an empty list', () => {
    expect(
      phraseReading('nanou', { outcome: 'not_understood', reason: 'no_intent' }, null, ctx),
    ).toBeNull();
    expect(read('nanou', 'no_intent', { locale: 'en', units: 'metric' })).toBeNull();
    const empty = applyPhrases(doc({}), 'pt-BR');
    expect(
      phraseReading('nanou', { outcome: 'not_understood', reason: 'no_intent' }, empty, ctx),
    ).toBeNull();
  });

  it('never gives undo or a medicine command', () => {
    const kinds = applied.entries.map((e) => e.intent as string);
    expect(kinds).not.toContain('undo');
    expect(kinds.some((kind) => kind.includes('medication'))).toBe(false);
    expect(Object.keys(PHRASE_INTENTS)).not.toContain('undo');
  });
});

/*
 * A phrase never lifts a deliberate refusal (orchestrator decision during V2, recorded in design 53 section 2.5 point
 * 3). Tap and speak's word rules (voice/tapParser.ts `tapRefusal`: an order to someone else, a comment on how much,
 * "hoje" / "today", a sentence cut short, a question tag) only run when the strict parser read a command, so rule T
 * runs them with the entry's own command; and a `diaper_kind` refusal needs a word outside the closed vocabulary.
 */
describe('rule T keeps the refusals tap and speak makes on purpose', () => {
  it.each([
    ['pt-BR', 'troca a fralda', 'diaper', { diaper: 'wet' }, 'diaper_kind (troca a fralda)'],
    ['pt-BR', 'troca a fralda de caca', 'diaper', { diaper: 'dirty' }, 'instruction'],
    ['pt-BR', 'fralda', 'diaper', { diaper: 'wet' }, 'diaper_kind (fralda)'],
    ['pt-BR', 'fralda', 'diaper', { diaper: 'both' }, 'diaper_kind (fralda)'],
    ['pt-BR', 'fez muito caca', 'diaper', { diaper: 'dirty' }, 'report'],
    ['pt-BR', 'fez caca hoje', 'diaper', { diaper: 'dirty' }, 'report'],
    ['pt-BR', 'fralda de caca de', 'diaper', { diaper: 'dirty' }, 'cut_short'],
    ['en', 'change the diaper', 'diaper', { diaper: 'wet' }, 'diaper_kind (change the diaper)'],
    ['en', 'change the stinky diaper', 'diaper', { diaper: 'dirty' }, 'instruction'],
    ['en', 'stinky diaper today', 'diaper', { diaper: 'dirty' }, 'report'],
    ['en', 'conked out right', 'sleep_start', {}, 'question'],
  ] as const)('%s "%s" -> %s is refused (%s)', (locale, phrase, intent, slots, said) => {
    const problem = ruleT(phrase, intent, slots, locale);
    expect(problem?.code).toBe('not_teachable');
    expect(problem?.detail).toContain(said);
  });

  it('still keeps a diaper_kind phrase with a word the parser lacks', () => {
    expect(ruleT('fralda de caca', 'diaper', { diaper: 'dirty' })).toBeNull();
    expect(ruleT('stinky diaper', 'diaper', { diaper: 'dirty' }, 'en')).toBeNull();
  });

  it('keeps "she pooped a ton": "ton" is no quality word of the lexicon (a lexicon gap, reported, not changed)', () => {
    expect(ruleT('she pooped a ton', 'diaper', { diaper: 'dirty' }, 'en')).toBeNull();
  });
});
