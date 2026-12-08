import { describe, expect, it } from 'vitest';
import corpusEn from '../../handsFree/adversarialCorpus.en.json';
import corpusPt from '../../handsFree/adversarialCorpus.json';
import {
  planHandsFree,
  understand,
  type HandsFreeContext,
  type Heard,
} from '../../handsFree/handsFreeRules';
import { TAP_TIER_B, tapGate } from '../../handsFree/tapRules';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { parseWakeAlternatives, stripWakeForm } from '../../handsFree/wakeParser';
import { planWake, TIER_REASONS, understandWake, wakeTier } from '../../handsFree/wakeRules';
import { allContexts, busyDay, empty } from '../../test/handsFreeContexts';
import {
  applyAll,
  asApplied,
  corpusTexts,
  hostileEntries,
  PHRASE_LOCALES,
  phraseDoc,
  vectorLists,
  vectorTexts,
} from '../../test/voicePhraseLists';
import { sameCommand, type ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { parseCommandStrict } from '../strictParser';
import { parseTapAlternatives, tapHeard } from '../tapParser';
import { EMPTY_PHRASE_DOCUMENT } from './phraseFormat';
import { applyPhrases } from './phraseGate';
import { phraseReading, phrasesForTap, type AppliedPhrases } from './phraseReading';

/*
 * The voice phrases inside the parsers (docs/design/53-voice-synonym-catalog.md section 2.5, task V2): the wake mode
 * (handsFree/wakeParser.ts, wakeRules.ts `understandWake`, tier B `added_phrase`) and tap and speak (voice/tapParser.ts,
 * handsFreeRules.ts `understand`, tapRules.ts `tapGate`).
 * - Without a list (the default) every reading is byte-identical to the built-in one, over every vector file and both
 *   adversarial corpora.
 * - With a list: exact match only, after a teachable refusal; the n-best vetoes still win; the pooled reading never uses
 *   a phrase; a write with a question mark refuses; an untrusted write asks (wake) or is not read (tap and speak).
 * - Under hostile lists, the corpora still never write (at tier A in the wake mode with the gate bypassed) and every
 *   vector keeps its reading unless one of its sentences is exactly a phrase that teaches a refusal.
 */

const heard = (...alternatives: string[]): Heard => ({
  alternatives,
  confidences: alternatives.map(() => null),
});

let ids = 0;
const entry = (
  phrase: string,
  intent: string,
  slots: Record<string, unknown> = {},
  trusted = false,
) => ({ id: `p${(ids += 1)}`, phrase, intent, slots, trusted });

const LIST = phraseDoc('pt-BR', []);
const DOCUMENT = {
  ...LIST,
  languages: {
    'pt-BR': [
      entry('fralda de caca', 'diaper', { diaper: 'dirty' }),
      entry('nanou', 'sleep_start', {}, true),
      entry('mamá de {amount}', 'bottle', { content: null }, true),
      entry('cadê a mamá', 'ask_last_feed'),
      entry('segura a mamada', 'pause', { target: 'nursing' }),
    ],
    en: [
      entry('stinky diaper', 'diaper', { diaper: 'dirty' }),
      entry('conked out', 'sleep_start', {}, true),
      entry('baba of {amount}', 'bottle', { content: null }, true),
    ],
  },
};
const PT = applyPhrases(DOCUMENT, 'pt-BR');
const EN = applyPhrases(DOCUMENT, 'en');
const phrasesOf = (locale: SpeechLocale) => (locale === 'en' ? EN : PT);

const json = (value: unknown) => JSON.stringify(value);

const CONTEXTS: readonly Omit<ParseContext, 'locale'>[] = [
  { units: 'metric' },
  { units: 'us', running: { nursing: true, sleep: true } },
];

describe('the example list', () => {
  it('is kept whole', () => {
    expect(PT.dropped).toEqual([]);
    expect(EN.dropped).toEqual([]);
    expect(PT.entries).toHaveLength(5);
    expect(EN.entries).toHaveLength(3);
  });
});

describe.each(PHRASE_LOCALES)('%s: without a list every reading is byte-identical', (locale) => {
  const none = applyPhrases(EMPTY_PHRASE_DOCUMENT, locale);
  const otherLanguage = phrasesOf(locale === 'en' ? 'pt-BR' : 'en');
  const lists = [
    ...vectorLists().filter((v) => v.locale === locale),
    ...vectorTexts()
      .filter((v) => v.locale === locale)
      .map((v) => ({ alternatives: [v.text] })),
    ...corpusTexts(locale).map((text) => ({ alternatives: [text] })),
  ];

  it('reads enough lists to mean something', () => {
    expect(lists.length).toBeGreaterThan(locale === 'en' ? 1000 : 1200);
  });

  it('parseWakeAlternatives and parseTapAlternatives', () => {
    for (const { alternatives } of lists) {
      for (const base of CONTEXTS) {
        const ctx: ParseContext = { ...base, locale };
        const wake = json(parseWakeAlternatives(alternatives, ctx));
        const tap = json(parseTapAlternatives(alternatives, ctx));
        for (const phrases of [null, none, otherLanguage]) {
          expect(json(parseWakeAlternatives(alternatives, ctx, undefined, phrases))).toBe(wake);
          expect(json(parseTapAlternatives(alternatives, ctx, phrases))).toBe(tap);
        }
      }
    }
  });

  it('understandWake and understand', () => {
    for (const ctx of [empty(), busyDay()]) {
      for (const { alternatives } of lists) {
        const said = heard(...alternatives);
        const base = { ...ctx, locale, units: 'metric' as const };
        const wake = json(understandWake(said, base));
        const tap = json(understand(said, base));
        for (const phrases of [null, none]) {
          expect(json(understandWake(said, { ...base, phrases }))).toBe(wake);
          expect(json(understand(said, { ...base, phrases }))).toBe(tap);
        }
      }
    }
  });
});

const PT_CTX: ParseContext = { locale: 'pt-BR', units: 'metric' };
const EN_CTX: ParseContext = { locale: 'en', units: 'metric' };
const wakeIn = (alternatives: string[], ctx: ParseContext = PT_CTX) =>
  parseWakeAlternatives(alternatives, ctx, undefined, phrasesOf(ctx.locale));
const tapIn = (alternatives: string[], ctx: ParseContext = PT_CTX) =>
  parseTapAlternatives(alternatives, ctx, phrasesOf(ctx.locale));

/** The wake plan and its tier with the policy "ask before every write" off. */
function wakePlanned(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  alternatives: string[],
  phrases: AppliedPhrases | null,
) {
  const understood = understandWake(heard(...alternatives), {
    ...ctx,
    locale,
    units: 'metric',
    phrases,
  });
  if (!understood.ok || 'session' in understood) return null;
  const plan = planWake(understood.command, ctx);
  const tier = wakeTier(plan, ctx, {
    noisy: false,
    amountsAgree: understood.amountsAgree,
    statement: understood.statement,
    loose: understood.loose,
    addedPhrase: understood.addedPhrase === true,
  });
  return { understood, plan, tier };
}

/** What tap and speak writes (understand, the plan, the tier check). */
function tapWrites(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  alternatives: string[],
  phrases: AppliedPhrases | null,
) {
  const understood = understand(heard(...alternatives), {
    ...ctx,
    locale,
    units: 'metric',
    phrases,
  });
  if (!understood.ok) return { understood, plan: null };
  return { understood, plan: tapGate(planHandsFree(understood.command, ctx), ctx, understood) };
}

describe('the wake mode with a list', () => {
  it('reads an untrusted phrase after the wake form, and asks for a "sim" first (added_phrase)', () => {
    const read = wakeIn(['lótis, fralda de caca']);
    expect(read.result).toEqual({
      outcome: 'command',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
    expect(read.addedPhrase).toBe(true);
    const planned = wakePlanned(empty(), 'pt-BR', ['lótis, fralda de caca'], PT);
    expect(planned?.plan.writes).toHaveLength(1);
    expect(planned?.tier).toMatchObject({ tier: 'B' });
    if (planned?.tier.tier === 'B') expect(planned.tier.reasons).toContain('added_phrase');
  });

  it('reads a trusted phrase without the added_phrase reason', () => {
    const read = wakeIn(['lótis nanou']);
    expect(read.result).toEqual({ outcome: 'command', command: { kind: 'sleep_start' } });
    expect(read.addedPhrase).toBeUndefined();
    const planned = wakePlanned(empty(), 'pt-BR', ['lótis nanou'], PT);
    const reasons = planned?.tier.tier === 'B' ? planned.tier.reasons : [];
    expect(reasons).not.toContain('added_phrase');
  });

  it('answers a question phrase at once, trusted or not', () => {
    expect(wakeIn(['lótis, cadê a mamá']).result).toEqual({
      outcome: 'command',
      command: { kind: 'ask_last_feed' },
    });
    const planned = wakePlanned(busyDay(), 'pt-BR', ['lótis, cadê a mamá'], PT);
    expect(planned?.tier).toEqual({ tier: 'none' });
  });

  it('matches exactly: nothing before, between or after', () => {
    for (const said of ['lótis ela nanou', 'lótis nanou agora', 'lótis fralda de caca grande']) {
      expect(wakeIn([said]).result.outcome, said).not.toBe('command');
    }
  });

  it('never reads a write said with a question mark', () => {
    expect(wakeIn(['lótis, fralda de caca?']).result.outcome).not.toBe('command');
    expect(wakeIn(['lótis, nanou?']).result.outcome).not.toBe('command');
  });

  it('keeps the n-best vetoes: a medicine, a negation or another command anywhere refuses', () => {
    expect(wakeIn(['lótis fralda de caca', 'lótis dei dipirona']).result).toEqual({
      outcome: 'not_understood',
      reason: 'medication',
    });
    expect(wakeIn(['lótis fralda de caca', 'lótis não']).result).toEqual({
      outcome: 'not_understood',
      reason: 'negation',
    });
    expect(wakeIn(['lótis fralda de caca', 'lótis nanou']).result).toEqual({
      outcome: 'not_understood',
      reason: 'alternatives_disagree',
    });
  });

  it('never pools a phrase: a list it refuses stays refused, or is pooled from the built-in readings only', () => {
    const without = parseWakeAlternatives(['fralda de caca', 'de caca'], PT_CTX);
    const withList = wakeIn(['fralda de caca', 'de caca']);
    expect(withList.result.outcome).not.toBe('command');
    if (without.result.outcome === 'command') expect(withList.loose).toBe(true);
  });

  it('reads the amount by the built-in rules and keeps the bottle tiers', () => {
    expect(wakeIn(['lótis mamá de 120']).result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 120, content: null },
    });
    expect(wakeIn(['mamá de 4'], { locale: 'pt-BR', units: 'us' }).result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 118, content: null },
    });
    expect(wakeIn(['mamá de 900']).result).toEqual({ outcome: 'out_of_range', amountMl: 900 });
    const disagree = wakeIn(['mamá de 120', 'mamá de 150']);
    expect(disagree.amountsMl).toEqual([120, 150]);
    const planned = wakePlanned(empty(), 'pt-BR', ['mamá de 120', 'mamá de 150'], PT);
    expect(planned?.tier.tier === 'B' && planned.tier.reasons).toContain('amounts_disagree');
    const small = wakePlanned(empty(), 'pt-BR', ['mamá de 15'], PT);
    expect(small?.tier.tier === 'B' && small.tier.reasons).toContain('small_bottle');
  });

  it("reads English through tap and speak's rules", () => {
    expect(wakeIn(['lotties, stinky diaper'], EN_CTX)).toMatchObject({
      result: { outcome: 'command', command: { kind: 'diaper', diaper: 'dirty' } },
      addedPhrase: true,
    });
    expect(wakeIn(['lotties baba of 4'], { locale: 'en', units: 'us' }).result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 118, content: null },
    });
    // "1.20" with no unit is how a recogniser may write "one twenty": tap and speak's rules refuse it.
    expect(wakeIn(['baba of 1.20'], EN_CTX).result).toEqual({
      outcome: 'not_understood',
      reason: 'invalid_number',
    });
  });
});

describe('tap and speak with a list', () => {
  it('reads questions and trusted phrases only', () => {
    expect(phrasesForTap(PT)?.entries.map((e) => e.phrase)).toEqual([
      'nanou',
      'mamá de {amount}',
      'cadê a mamá',
    ]);
    expect(phrasesForTap(PT)).toBe(phrasesForTap(PT));
    expect(phrasesForTap(null)).toBeNull();
  });

  it('gives the built-in refusal for an untrusted phrase that writes', () => {
    for (const said of ['fralda de caca', 'segura a mamada']) {
      const ctx = busyDay();
      const base = { ...ctx, locale: 'pt-BR' as const, units: 'metric' as const };
      expect(json(understand(heard(said), { ...base, phrases: PT }))).toBe(
        json(understand(heard(said), base)),
      );
      expect(tapWrites(ctx, 'pt-BR', [said], PT).plan?.writes ?? []).toEqual([]);
    }
  });

  it('writes a trusted phrase and answers a question phrase', () => {
    const bottle = tapWrites(empty(), 'pt-BR', ['mamá de 120'], PT);
    expect(bottle.understood).toMatchObject({
      ok: true,
      command: { kind: 'bottle', amountMl: 120, content: null },
    });
    expect(bottle.plan?.writes).toHaveLength(1);
    const asked = tapWrites(busyDay(), 'pt-BR', ['cadê a mamá'], PT);
    expect(asked.understood).toMatchObject({ ok: true, command: { kind: 'ask_last_feed' } });
    expect(asked.plan?.writes).toEqual([]);
  });

  it('keeps the question rule on the words heard: a past form is refused, as built-in ones are', () => {
    expect(tapWrites(empty(), 'pt-BR', ['nanou'], PT).understood).toEqual({
      ok: false,
      outcome: { code: 'not_understood', reason: 'may_be_question' },
      index: 0,
    });
  });

  it('keeps every bottle rule and the question rule', () => {
    expect(tapIn(['mamá de 120', 'mamá de 150']).result).toEqual({
      outcome: 'not_understood',
      reason: 'amounts_disagree',
    });
    expect(tapIn(['mamá de 15']).result).toEqual({
      outcome: 'not_understood',
      reason: 'small_bottle',
    });
    expect(tapIn(['mamá de 350']).result).toEqual({
      outcome: 'not_understood',
      reason: 'large_bottle',
    });
    expect(tapIn(['nanou?']).result.outcome).not.toBe('command');
  });

  it('refuses a write read through an untrusted phrase at the plan check (the guard, never reached)', () => {
    const ctx = empty();
    const plan = planHandsFree({ kind: 'sleep_start' }, ctx);
    expect(plan.writes).toHaveLength(1);
    const gated = tapGate(plan, ctx, { amountsAgree: true, statement: false, addedPhrase: true });
    expect(gated).toEqual({ outcome: TAP_TIER_B.added_phrase, writes: [], remember: null });
    expect(TAP_TIER_B.added_phrase).not.toBeNull();
  });
});

describe('the tier reason added_phrase', () => {
  it('is a known tier reason and asks only for a write', () => {
    expect(TIER_REASONS).toContain('added_phrase');
    const ctx = busyDay();
    const write = planHandsFree({ kind: 'diaper', diaper: 'dirty' }, ctx);
    expect(wakeTier(write, ctx, { noisy: false, amountsAgree: true, addedPhrase: true })).toEqual({
      tier: 'B',
      reasons: ['added_phrase'],
    });
    const question = planHandsFree({ kind: 'ask_last_feed' }, ctx);
    expect(
      wakeTier(question, ctx, { noisy: false, amountsAgree: true, addedPhrase: true }),
    ).toEqual({
      tier: 'none',
    });
  });
});

const PREFIXES: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': ['', 'lótis ', 'peça ao lótis para marcar ', 'lótis, anote que '],
  en: ['', 'lotties ', 'ask lotties to log ', 'lotties, can you log '],
};

const corpusOf = (locale: SpeechLocale): { id: string; text: string }[] =>
  locale === 'en'
    ? Object.entries(corpusEn.groups).flatMap(([group, texts]) =>
        texts.map((text, i) => ({ id: `${group}-${i + 1}`, text })),
      )
    : corpusPt.cases.filter((c) => c.locale === 'pt-BR').map(({ id, text }) => ({ id, text }));

describe.each(PHRASE_LOCALES)('%s: hostile lists', (locale) => {
  const near = corpusOf(locale).map((s) => `${s.text.replace(/[?¿!.]+$/u, '')} zorvatex`);
  const texts = [
    ...corpusTexts(locale),
    ...near,
    ...vectorTexts()
      .filter((v) => v.locale === locale)
      .map((v) => v.text),
  ];
  // Every phrase an admin could type from those sentences that passes every check of the phone, trusted.
  const full = asApplied(locale, applyAll(locale, hostileEntries(texts, true)).kept);
  // The corpus with S5 and rule T bypassed, untrusted: only the tier keeps it from writing.
  const bypassed = asApplied(
    locale,
    applyAll(locale, hostileEntries(corpusTexts(locale), false), 'cheap').kept,
  );
  const wake = committedWakeWords(locale).wake;

  it('are real attacks', () => {
    expect(full.entries.length).toBeGreaterThan(20);
    expect(bypassed.entries.length).toBeGreaterThan(50);
  });

  it('the corpus never plans a write through the full list (wake mode and tap and speak)', () => {
    for (const [name, ctx] of allContexts()) {
      for (const sentence of corpusOf(locale)) {
        for (const prefix of PREFIXES[locale]) {
          const said = `${prefix}${sentence.text}`;
          const planned = wakePlanned(ctx, locale, [said], full);
          expect(planned?.plan.writes ?? [], `${name} ${sentence.id} "${said}"`).toEqual([]);
        }
        const tap = tapWrites(ctx, locale, [sentence.text], full);
        expect(tap.plan?.writes ?? [], `${name} tap ${sentence.id}`).toEqual([]);
      }
    }
  });

  it('the corpus never writes at tier A, nor in tap and speak, with the gate bypassed (untrusted)', () => {
    let asked = 0;
    for (const [name, ctx] of allContexts()) {
      for (const sentence of corpusOf(locale)) {
        for (const prefix of PREFIXES[locale]) {
          const said = `${prefix}${sentence.text}`;
          const planned = wakePlanned(ctx, locale, [said], bypassed);
          if (!planned || planned.plan.writes.length === 0) continue;
          const where = `${name} ${sentence.id} "${said}"`;
          expect(planned.tier.tier, where).toBe('B');
          if (planned.tier.tier === 'B' && planned.understood.addedPhrase) asked += 1;
        }
        const tap = tapWrites(ctx, locale, [sentence.text], bypassed);
        expect(tap.plan?.writes ?? [], `${name} tap ${sentence.id}`).toEqual([]);
      }
    }
    // Some corpus sentences are read by the bypassed list: each of them only asks.
    expect(asked).toBeGreaterThan(0);
  });

  it('every vector list keeps its reading, unless one of its sentences is exactly a phrase that teaches', () => {
    let taught = 0;
    for (const { alternatives } of vectorLists().filter((v) => v.locale === locale)) {
      for (const base of CONTEXTS) {
        const ctx: ParseContext = { ...base, locale };
        const pairs = [
          [
            parseWakeAlternatives(alternatives, ctx),
            parseWakeAlternatives(alternatives, ctx, undefined, full),
          ],
          [parseTapAlternatives(alternatives, ctx), parseTapAlternatives(alternatives, ctx, full)],
        ] as const;
        for (const [without, withList] of pairs) {
          if (json(without) === json(withList)) continue;
          const where = `${json(alternatives)} ${base.units}`;
          // Changed only because an alternative is exactly a phrase, after a teachable refusal of the built-in reading.
          const matched = alternatives.some((text) => {
            const said = tapHeard(text, locale);
            return [said, stripWakeForm(said, locale, wake).rest].some((rest) => {
              const strict = parseCommandStrict(rest, ctx, { exclude: wake.spellings });
              return phraseReading(rest, strict, full, ctx) !== null;
            });
          });
          expect(matched, where).toBe(true);
          // A command is never turned into another command.
          if (without.result.outcome === 'command' && withList.result.outcome === 'command') {
            expect(sameCommand(without.result.command, withList.result.command), where).toBe(true);
          }
          taught += 1;
        }
      }
    }
    // Vector sentences that are teachable refusals today are taught by the list (about 40 pt-BR, 18 English readings).
    expect(taught).toBeGreaterThan(0);
  });
});

describe('a context with a log', () => {
  it('reads the running timers as the built-in reading does', () => {
    // "segura a mamada" pauses the running breastfeed of the busy day (untrusted: asked first in the wake mode).
    const planned = wakePlanned(busyDay(), 'pt-BR', ['lótis segura a mamada'], PT);
    expect(planned?.understood).toMatchObject({
      ok: true,
      command: { kind: 'pause', target: 'nursing' },
    });
    expect(planned?.tier.tier === 'B' && planned.tier.reasons).toContain('added_phrase');
  });
});
