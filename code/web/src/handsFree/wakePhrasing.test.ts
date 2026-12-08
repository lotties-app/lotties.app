import { describe, expect, it } from 'vitest';
import { allContexts, entry, MIN, TYPES } from '../test/handsFreeContexts';
import { isReadOnlyCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import ptVectors from './wakeCommandVectors.json';
import enVectors from './wakeEnglishVectors.json';
import { parseWakeAlternatives } from './wakeParser';
import { statementShaped } from '../voice/statementShape';
import {
  LIVE_SPOKEN_MAX_AGE_MS,
  TWIN_WINDOW_MS,
  liveSpokenMoment,
  planWake,
  recentTwin,
  understandWake,
  wakeTier,
} from './wakeRules';

/*
 * No punctuation can be relied on (Vosk never writes "?"): a wake command worded as a statement that could be a
 * question by intonation never writes at once (tier B `may_be_question`), in both languages, by the words' form
 * (docs/design/51-wake-word.md section 4.3, fix round 1 of T4). A clear command (a noun form, an imperative, or any
 * sentence after a request verb) stays as it was.
 */

/** The tester's sentences and their English equivalents: each could be a question asked by intonation. */
const QUESTIONS_BY_INTONATION: Readonly<Record<SpeechLocale, string[]>> = {
  'pt-BR': [
    'ela dormiu',
    'dormiu',
    'fez cocô',
    'fez xixi',
    'ela fez cocô',
    'já tomou mamadeira de 120',
    'tomou mamadeira de 120',
    'ela acordou',
    'acordou',
    'ela já acordou',
    'já acordou',
    'o sono acabou',
    'pegou no sono',
    'começou no peito direito',
    'parou de mamar',
  ],
  en: [
    'she fell asleep',
    'fell asleep',
    'she pooped',
    'she peed',
    'woke up',
    'she woke up',
    'she drank 90 ml',
    'she had 4 ounces',
    'had a bottle of 120 ml',
    'she just woke up',
    'done nursing',
    'sleep over',
    'nap over',
    'nursing over',
  ],
};

/** Clear commands: noun forms, imperatives, and anything after a request verb. */
const CLEAR: Readonly<Record<SpeechLocale, string[]>> = {
  'pt-BR': [
    'mamadeira de 120',
    'mamadeira de 120 ml',
    'fralda de xixi',
    'fralda de cocô',
    'xixi e cocô',
    'peito esquerdo',
    'pausa a mamada',
    'retoma o sono',
    'desfazer',
    'marque que ela dormiu',
    'registre que ela acordou',
    'anote que fez cocô',
  ],
  en: [
    'bottle of 120 ml',
    '120 ml bottle',
    'four ounce bottle',
    'bottle of one hundred twenty',
    'wet diaper',
    'dirty diaper',
    'left breast',
    'start nursing on the right',
    'stop nursing',
    'pause nursing',
    'resume sleep',
    // "feed" ends in -ed but is no past form (design 49b section 3c).
    'pause the feed',
    'resume the feed',
    'breastfeed',
    'undo',
    'log a wet diaper',
    'record that she woke up',
  ],
};

/** Question openers without their mark, and English "already" (refused as tap and speak does): never a write. */
const OPENERS: Readonly<Record<SpeechLocale, string[]>> = {
  'pt-BR': ['será que ela dormiu', 'quando ela dormiu', 'será que fez cocô', 'quando ela acordou'],
  en: [
    'did she poop',
    'has he pooped',
    'did she fall asleep',
    'is she asleep',
    'has she woken up',
    'she already woke up',
  ],
};

const WAKE: Readonly<Record<SpeechLocale, string>> = { 'pt-BR': 'lótis, ', en: 'Lotties, ' };
const running = { nursing: true, sleep: true };

describe.each(['pt-BR', 'en'] as const)('statement-shaped wake commands in %s', (locale) => {
  const parse = (text: string) =>
    parseWakeAlternatives([WAKE[locale] + text], { locale, units: 'metric', running });

  it.each(QUESTIONS_BY_INTONATION[locale])('"%s" is a command that asks first', (text) => {
    const read = parse(text);
    expect(read.result.outcome, text).toBe('command');
    expect(read.statement, text).toBe(true);
  });

  it.each(CLEAR[locale])('"%s" stays a clear command', (text) => {
    const read = parse(text);
    expect(read.result.outcome, text).toBe('command');
    expect(read.statement, text).toBe(false);
  });

  it.each(OPENERS[locale])('"%s" (a question without its mark) writes nothing', (text) => {
    // A question about the last sleep or diaper is answered (design 51 section 18): it only reads.
    const { result } = parse(text);
    if (result.outcome === 'command') expect(isReadOnlyCommand(result.command), text).toBe(true);
  });

  it('classifies a statement in any alternative of the n-best list', () => {
    const [clear] = CLEAR[locale];
    const [question] = QUESTIONS_BY_INTONATION[locale];
    expect(
      parseWakeAlternatives([WAKE[locale] + clear, WAKE[locale] + question], {
        locale,
        units: 'metric',
        running,
      }).statement,
    ).toBe(true);
  });
});

describe('the rule by construction', () => {
  it('never makes a request-verb sentence statement-shaped, and reads numbers as numbers', () => {
    expect(statementShaped('ela dormiu', 'pt-BR', true)).toBe(false);
    expect(statementShaped('bottle of one hundred twenty', 'en', false)).toBe(false);
    expect(statementShaped('she pooped', 'en', true)).toBe(false);
  });

  it('asks (tier B may_be_question) for every vector command worded as a statement, on every fixture log', () => {
    const vectors: { locale: SpeechLocale; text: string }[] = [
      ...ptVectors.commands.map((c) => ({ locale: c.locale as SpeechLocale, text: c.text })),
      ...enVectors.commands.map((c) => ({ locale: 'en' as SpeechLocale, text: c.text })),
    ];
    let asked = 0;
    for (const { locale, text } of vectors) {
      for (const [, context] of allContexts()) {
        const understood = understandWake(
          { alternatives: [WAKE[locale] + text], confidences: [0.9] },
          { locale, units: 'metric', events: context.events, types: context.types },
        );
        if (!understood.ok || !('command' in understood)) continue;
        const plan = planWake(understood.command, context);
        if (plan.writes.length === 0) continue;
        const tier = wakeTier(plan, context, {
          noisy: false,
          amountsAgree: understood.amountsAgree,
          statement: understood.statement,
        });
        if (understood.statement) {
          asked += 1;
          expect(tier.tier === 'B' && tier.reasons.includes('may_be_question'), text).toBe(true);
        }
      }
    }
    expect(asked).toBeGreaterThan(10);
  });
});

describe('the pure rules of fix rounds 1 and 2', () => {
  const NOW = new Date('2026-11-28T10:00:00.000Z');
  const diaper = (minutesAgo: number, payload: Record<string, unknown>, deleted = false) =>
    entry(
      TYPES[2].id,
      new Date(NOW.getTime() - minutesAgo * MIN),
      deleted ? { deletedAt: NOW.toISOString() } : {},
      payload,
    );
  const plan = {
    writes: [
      {
        op: 'create' as const,
        typeId: TYPES[2].id,
        startedAt: NOW.toISOString(),
        endedAt: NOW.toISOString(),
        payload: { content: 'wet', via: 'handsfree' },
        undoable: 'diaper' as const,
      },
    ],
  };

  it('finds a repeat: same type and values, made by hands-free, within the kind window', () => {
    expect(TWIN_WINDOW_MS.diaper).toBe(2 * MIN);
    expect(
      recentTwin(plan, { events: [diaper(1, { content: 'wet', via: 'handsfree' })] }),
    ).not.toBeNull();
    expect(
      recentTwin(plan, { events: [diaper(3, { content: 'wet', via: 'handsfree' })] }),
    ).toBeNull();
    expect(
      recentTwin(plan, { events: [diaper(1, { content: 'dirty', via: 'handsfree' })] }),
    ).toBeNull();
    // A deleted one is not a repeat.
    expect(
      recentTwin(plan, { events: [diaper(1, { content: 'wet', via: 'handsfree' }, true)] }),
    ).toBeNull();
  });

  it('counts an entry of any origin, created within the window (fix round 2)', () => {
    // Tapped in the app (no origin mark) or logged by Alexa: still a repeat.
    expect(recentTwin(plan, { events: [diaper(1, { content: 'wet' })] })).not.toBeNull();
    expect(
      recentTwin(plan, { events: [diaper(1, { content: 'wet', via: 'alexa' })] }),
    ).not.toBeNull();
    // Backfilled now for three hours ago, or created long ago and edited now: not a repeat.
    const backfilled = { ...diaper(180, { content: 'wet' }), createdAt: NOW.toISOString() };
    const edited = {
      ...diaper(1, { content: 'wet' }),
      createdAt: new Date(NOW.getTime() - 180 * MIN).toISOString(),
      clientUpdatedAt: NOW.toISOString(),
    };
    expect(recentTwin(plan, { events: [backfilled] })).toBeNull();
    expect(recentTwin(plan, { events: [edited] })).toBeNull();
  });

  it('matches in both directions when no value conflicts (fix round 2)', () => {
    const bottle = (payload: Record<string, unknown>) => ({
      writes: [
        {
          op: 'create' as const,
          typeId: TYPES[0].id,
          startedAt: NOW.toISOString(),
          endedAt: NOW.toISOString(),
          payload: { ...payload, via: 'handsfree' },
          undoable: 'bottle' as const,
        },
      ],
    });
    const stored = (payload: Record<string, unknown>) =>
      entry(TYPES[0].id, new Date(NOW.getTime() - 20_000), {}, { ...payload, via: 'handsfree' });
    const plain = { method: 'bottle', amount_ml: 120 };
    const formula = { method: 'bottle', amount_ml: 120, content: 'formula', formula_id: 'f-now' };
    expect(recentTwin(bottle(formula), { events: [stored(plain)] })).not.toBeNull();
    expect(recentTwin(bottle(plain), { events: [stored(formula)] })).not.toBeNull();
    // A different amount, or formula against breast milk, is another bottle.
    expect(recentTwin(bottle({ ...plain, amount_ml: 90 }), { events: [stored(plain)] })).toBeNull();
    expect(
      recentTwin(bottle({ ...formula, content: 'breast_milk' }), { events: [stored(formula)] }),
    ).toBeNull();
  });

  it('bounds a live spoken moment to 2 minutes ago', () => {
    const now = NOW.getTime();
    expect(LIVE_SPOKEN_MAX_AGE_MS).toBe(2 * MIN);
    expect(liveSpokenMoment(now - MIN, now)).toEqual(new Date(now - MIN));
    expect(liveSpokenMoment(now - 3 * MIN, now)).toBeNull();
    expect(liveSpokenMoment(now - 3 * 60 * MIN, now)).toBeNull();
  });
});
