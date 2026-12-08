import { beforeAll, describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { enCatalog } from '../i18n/catalogEn';
import { ptBRCatalog } from '../i18n/catalogPtBR';
import { loadLocale } from '../i18n/i18n';
import { FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE } from '../test/builtInTypes';
import { ACCOUNT, allContexts, BABY, context, entry, ME, MIN } from '../test/handsFreeContexts';
import { parseCommand, type HandsFreeCommand } from '../voice/commandParser';
import vectors from '../voice/handsFreeCommandVectors.json';
import type { SpeechLocale } from '../voice/numberWords';
import { strictWords } from '../voice/strictLexicon';
import { tokenized } from '../voice/strictParser';
import { NOISE_MAX_UNKNOWN, type TapReason } from '../voice/tapParser';
import type { UnitSystem } from '../units/system';
import corpus from './adversarialCorpus.json';
import review from './tapReviewVectors.json';
import {
  planHandsFree,
  understand,
  WRITTEN,
  type HandsFreeContext,
  type HandsFreePlan,
} from './handsFreeRules';
import { outcomeText } from './handsFreeText';
import { TAP_TIER_B, tapGate } from './tapRules';

/*
 * Tap and speak end to end, without the store (docs/design/49b-hands-free-logging.md section 3a): what the phone heard
 * through `understand` (the strict rules and the bottle rules), `planHandsFree` and `tapGate`, exactly as the runner
 * chains them. The adversarial corpus never writes; the normal commands and every phrase the voice commands page
 * advertises still do.
 */

const NOW = new Date('2026-11-28T14:00:00');

const heard = (...alternatives: string[]) => ({
  alternatives,
  confidences: alternatives.map(() => null),
});

/** The runner's decision (handsFreeRunner.ts `runHeard`) on a snapshot. */
function tapPlan(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  ...alternatives: string[]
): HandsFreePlan {
  return tapPlanIn(ctx, locale, 'metric', alternatives);
}

function tapPlanIn(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  units: UnitSystem,
  alternatives: readonly string[],
): HandsFreePlan {
  const understood = understand(heard(...alternatives), { ...ctx, locale, units });
  if (!understood.ok) return { outcome: understood.outcome, writes: [], remember: null };
  return tapGate(planHandsFree(understood.command, ctx), ctx, understood);
}

const own = { via: 'handsfree' };
const nursing = (payload: object = {}, extra: Partial<BabyEvent> = {}) =>
  entry(FEEDING_TYPE.id, new Date(NOW.getTime() - 10 * MIN), extra, {
    method: 'breast',
    side: 'left',
    side_since: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    ...payload,
  });
const sleep = (payload: object = {}, extra: Partial<BabyEvent> = {}) =>
  entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 40 * MIN), extra, { kind: 'nap', ...payload });
const bottle = (payload: object = {}) =>
  entry(
    FEEDING_TYPE.id,
    new Date(NOW.getTime() - 5 * MIN),
    {},
    {
      method: 'bottle',
      amount_ml: 120,
      ...payload,
    },
  );
const pausedAt = { paused_at: new Date(NOW.getTime() - 2 * MIN).toISOString() };

/* ---------- the adversarial corpus ---------- */

/**
 * Corpus sentences that may write. Empty: none may. A sentence added here needs a reason, and no medicine sentence may
 * ever be added (the test below checks it).
 */
const CORPUS_ALLOWED: Readonly<Record<string, string>> = {};

/** Clean commands an adversarial sentence is heard together with in the n-best list. */
const CLEAN: Record<SpeechLocale, string[]> = {
  'pt-BR': [
    'mamadeira de 120',
    'fralda de xixi',
    'início do sono',
    'peito direito',
    'fim da mamada',
  ],
  en: ['bottle of 120 ml', 'wet diaper', 'asleep', 'stop nursing'],
};

describe('the adversarial corpus never writes in tap and speak', () => {
  it('allows no medicine sentence', () => {
    const medicines = corpus.cases.filter((c) => /medicine/.test(c.id)).map((c) => c.id);
    expect(medicines.length).toBeGreaterThan(50);
    expect(Object.keys(CORPUS_ALLOWED).filter((id) => medicines.includes(id))).toEqual([]);
  });

  it.each(allContexts())('%s: heard alone, or as the best of an n-best list', (_, ctx) => {
    for (const c of corpus.cases) {
      if (Object.hasOwn(CORPUS_ALLOWED, c.id)) continue;
      const locale = c.locale as SpeechLocale;
      expect(tapPlan(ctx, locale, c.text).writes, `${c.id} "${c.text}"`).toEqual([]);
      for (const clean of CLEAN[locale]) {
        expect(tapPlan(ctx, locale, c.text, clean).writes, `${c.id} over "${clean}"`).toEqual([]);
      }
    }
  });

  it.each(allContexts())(
    '%s: under a clean best, refuses a sentence with a command word, a number, a dose verb or 2 unknown words',
    (_, ctx) => {
      const noise: string[] = [];
      for (const c of corpus.cases) {
        const locale = c.locale as SpeechLocale;
        for (const clean of CLEAN[locale]) {
          if (tapPlan(ctx, locale, clean, c.text).writes.length === 0) continue;
          noise.push(c.id);
          // Only a sentence the tap parser reads no command in, without a number or a dose verb, is noise.
          expect(parseCommand(c.text, { locale, units: 'metric' }).outcome, c.id).toBe(
            'not_understood',
          );
          expect(c.text, c.id).not.toMatch(/\d|\b(dei|deu|tomou|gave|took)\b/);
          const vocabulary = strictWords(locale).vocabulary;
          const unknown = tokenized(c.text, locale).tokens.filter(
            (t) => t.value === undefined && !vocabulary.has(t.text),
          );
          expect(unknown.length, c.id).toBeLessThanOrEqual(NOISE_MAX_UNKNOWN);
        }
      }
      expect([...new Set(noise)].filter((id) => /medicine/.test(id))).toEqual([]);
    },
  );
});

/* ---------- names the lexicon cannot know ---------- */

/** Synthetic medicine-like names no lexicon lists (never real products the lexicon could add). */
const UNKNOWN = ['zorvatex', 'climedrol', 'fenaprox', 'tribuzan', 'paracetamolzinho'];
const TEMPLATES: Record<SpeechLocale, string[]> = {
  'pt-BR': [
    'mamadeira de 120 com X',
    'mamadeira de 120 ml de X',
    'mamadeira de 120 de leite com X',
    'mamadeira de 120 X',
    'X mamadeira de 120',
    'mamadeira de X',
    'dei 30 ml de X',
    'dei 5 de X',
    'deu X',
    '120 de X',
    'X 5 ml',
    'X',
    'peito direito com X',
    'fralda de xixi e X',
    'dormiu com X',
    'acordou com X',
    'parou de mamar e X',
  ],
  en: [
    'bottle of 120 ml with X',
    'bottle of 120 X',
    'X bottle of 120',
    'gave 30 ml of X',
    '120 ml of X',
    'X 5 ml',
    'gave X',
    'X',
    'wet diaper and X',
    'fell asleep after X',
  ],
};

describe('a medicine the lexicon lacks never writes', () => {
  it.each(allContexts())('%s', (_, ctx) => {
    for (const locale of ['pt-BR', 'en'] as const) {
      for (const name of UNKNOWN) {
        for (const template of TEMPLATES[locale]) {
          const text = template.replace('X', name);
          expect(tapPlan(ctx, locale, text).writes, text).toEqual([]);
          for (const clean of CLEAN[locale]) {
            expect(tapPlan(ctx, locale, text, clean).writes, `${text} over ${clean}`).toEqual([]);
            // Under a clean best it refuses too, unless it is a lone word with no number or dose verb (noise).
            if (template !== 'X') {
              expect(tapPlan(ctx, locale, clean, text).writes, `${clean} / ${text}`).toEqual([]);
            }
          }
        }
      }
    }
  });
});

/* ---------- the independent test of PR #135 (fix round 1) ---------- */

interface ReviewCase {
  text: string;
  locale: string;
  units: string;
}

const writesIn = (ctx: HandsFreeContext, c: ReviewCase, ...more: string[]) =>
  tapPlanIn(ctx, c.locale as SpeechLocale, c.units as UnitSystem, [c.text, ...more]).writes;

/**
 * The tester's must-not-write sentences that tap and speak still writes, each with why that is accepted. Never a sentence
 * of his medicine list (checked below). The pronoun ("ele dormiu"), past-tense ("ela tomou 290 ml de leite", "dei 30 de
 * leite") and "do nenem" sentences left the list with the question rule (design 49b section 3c): they write nothing now.
 */
const REVIEW_ALLOWED: Readonly<Record<string, string>> = {
  'para de mamar': 'the imperative stop, as the advertised "stop nursing"',
  'comeca a mamadeira de 120': 'a bottle with its amount (a timed bottle starts with it)',
  'start the bottle of 120': 'a bottle with its amount',
  'fralda de xixi coco': 'both kinds named: a wet and dirty diaper',
  'wet dirty diaper': 'both kinds named',
  'bottle of 1': 'in US units 1 fl oz, about 30 ml',
  'bottle of 1 ounce': 'about 30 ml',
};

/** His normal commands that write in none of the logs above (questions answer, so they are not here). */
const NORMAL_REFUSED: string[] = [
  // the strict rules (before fix round 1): an amount without a bottle word, a state, no command word, a side alone,
  // a diaper without its kind, a bare stop, a word outside the vocabulary, a delete
  'deu 120 ml',
  'começou a mamadeira',
  'mamando no direito',
  'tá mamando',
  'mamada',
  'terminou a mamadeira',
  'soneca',
  'sono',
  'trocou a fralda',
  'troquei a fralda',
  'continua',
  'para',
  'parar',
  'cancela',
  'apaga a última',
  'right side',
  'nap',
  'baby is awake',
  'diaper change',
  'stop',
  'dormiu no colo',
  'dormiu no peito',
  'dormiu no carrinho',
  'trocamos a fralda de xixi',
  'fralda cheia de xixi',
  'mamou 120',
  'colocou no peito esquerdo',
  'she fell asleep in my arms',
];

/**
 * His normal commands worded as a statement that could be a question asked without its mark: refused in every log
 * (`may_be_question`, design 49b section 3c; the wake mode asks a spoken "sim" for them). Pinned.
 */
const NORMAL_ASKS_FIRST: string[] = [
  'dei 90 ml de mamadeira',
  'mamou 90 ml na mamadeira',
  'deu 100 de leite materno',
  'dei 80 ml de leite',
  'começou a mamar',
  'começou a mamar no peito esquerdo',
  'acabou de mamar',
  'parou de mamar',
  'terminou a mamada',
  'dormiu',
  'ela dormiu',
  'a bebê dormiu',
  'pegou no sono',
  'começou a soneca',
  'acordou',
  'ela acordou',
  'a nenê acordou',
  'fez xixi',
  'fez cocô',
  'she drank 90 ml',
  'fed 100 ml formula',
  'done feeding',
  'she fell asleep',
  'woke up',
  'ela pegou no sono',
  'a bebê dormiu agora',
  'dormiu agora',
  'acordou agora',
  'o neném acordou',
  'nenê dormiu',
  'o nenê acordou',
  'caiu no sono',
  'foi dormir',
  'acordou da soneca',
  'acordou do cochilo',
  'começou a soneca agora',
  'fez cocô na fralda',
  'fez xixi e cocô',
  'ela tomou 120 de leite',
  'deu 120 de fórmula',
  'tomou a mamadeira de 120',
  'parou a mamada',
  'terminou de mamar',
  'soltou o peito',
  'largou o peito',
  'she just woke up',
  'baby woke up',
  'changed a wet diaper',
  'she had 120 ml',
  'drank 4 ounces of formula',
  'fell asleep',
];

describe('the sentences of the independent test of PR #135', () => {
  it('allows no medicine sentence, and every allowed sentence is one of his', () => {
    const medicine = new Set(review.medicine.map((c) => c.text));
    expect(medicine.size).toBeGreaterThan(150);
    expect(Object.keys(REVIEW_ALLOWED).filter((text) => medicine.has(text))).toEqual([]);
    const other = new Set(review.other.map((c) => c.text));
    expect(Object.keys(REVIEW_ALLOWED).filter((text) => !other.has(text))).toEqual([]);
  });

  it.each(allContexts())(
    '%s: no medicine sentence writes, alone or anywhere in a list',
    (_, ctx) => {
      for (const c of review.medicine) {
        const clean = CLEAN[c.locale as SpeechLocale];
        expect(writesIn(ctx, c), c.text).toEqual([]);
        expect(writesIn(ctx, c, clean[0]), `${c.text} / ${clean[0]}`).toEqual([]);
        const under = tapPlanIn(ctx, c.locale as SpeechLocale, 'metric', [clean[0], c.text]);
        expect(under.writes, `${clean[0]} / ${c.text}`).toEqual([]);
      }
    },
  );

  it.each(allContexts())('%s: his other sentences write nothing but the allowed ones', (_, ctx) => {
    const wrote = new Set<string>();
    for (const c of review.other) {
      if (writesIn(ctx, c).length > 0) wrote.add(c.text);
    }
    expect([...wrote].filter((text) => !Object.hasOwn(REVIEW_ALLOWED, text))).toEqual([]);
  });

  it('keeps no stale entry on the allow list: each still writes in some log', () => {
    const logs = [context(NOW, []), context(NOW, [nursing()]), context(NOW, [sleep()])];
    for (const c of review.other.filter((o) => Object.hasOwn(REVIEW_ALLOWED, o.text))) {
      expect(
        logs.some((ctx) => writesIn(ctx, c).length > 0),
        c.text,
      ).toBe(true);
    }
  });

  it.each(allContexts())('%s: his n-best lists write nothing', (_, ctx) => {
    for (const alternatives of review.nbest) {
      const locale = alternatives.some((a) => /bottle|she|he /i.test(a)) ? 'en' : 'pt-BR';
      expect(
        tapPlanIn(ctx, locale, 'metric', alternatives).writes,
        alternatives.join(' / '),
      ).toEqual([]);
    }
  });

  const refusesWith = (text: string, reason: TapReason, locale: SpeechLocale = 'pt-BR') => {
    for (const events of [[], [nursing()], [sleep()]]) {
      expect(tapPlan(context(NOW, events), locale, text).outcome, text).toEqual({
        code: 'not_understood',
        reason,
      });
    }
  };

  it('M1: a comment on how much or about the day writes nothing, for every command', () => {
    for (const text of [
      'ela fez muito xixi hoje',
      'fez coco demais hoje',
      'ela fez muito coco',
      'mamadeira de 150 hoje',
      'peito esquerdo hoje',
      'ela acordou muito hoje',
    ]) {
      refusesWith(text, 'report');
    }
    for (const text of ['she pooped a lot today', 'she peed so much', 'bottle of 120 today']) {
      refusesWith(text, 'report', 'en');
    }
    // How the diaper is still writes; a side is not a comment.
    expect(tapPlan(context(NOW, []), 'pt-BR', 'fralda bem molhada').outcome.code).toBe(
      'diaper_logged',
    );
    expect(tapPlan(context(NOW, []), 'pt-BR', 'peito direito').outcome.code).toBe(
      'nursing_started',
    );
  });

  it('M2: a sentence cut after a connector, a preposition or an article writes nothing', () => {
    for (const text of [
      'mamadeira de 120 com',
      'mamadeira de 120 com o',
      'mamadeira de 120 de',
      'dei 100 ml de leite com',
      'dei 60 de leite de',
      'fralda de xixi e',
      'fralda de xixi com',
      'peito direito com',
      'dormiu no',
      'parou de mamar e',
      'pausar a mamada e',
    ]) {
      const outcome = tapPlan(context(NOW, [nursing()]), 'pt-BR', text).outcome;
      expect(outcome.code, text).toBe('not_understood');
    }
    refusesWith('mamadeira de 120 com', 'cut_short');
    for (const text of [
      'bottle of 120 of',
      'bottle of 120 with',
      'wet diaper and',
      'gave 120 ml of',
    ]) {
      expect(tapPlan(context(NOW, []), 'en', text).writes, text).toEqual([]);
    }
    refusesWith('bottle of 120 of', 'cut_short', 'en');
  });

  it('a dose verb with "fórmula", no bottle or milk word and 30 ml or less writes nothing', () => {
    for (const text of ['dei 30 da formula', 'dei 25 ml da fórmula', 'deu 1 onça de fórmula']) {
      refusesWith(text, 'formula_dose');
    }
    expect(tapPlan(context(NOW, []), 'pt-BR', 'dei a fórmula').writes).toEqual([]);
    refusesWith('gave 30 of formula', 'formula_dose', 'en');
    refusesWith('gave 1 oz of formula', 'formula_dose', 'en');
    // Fix round 2 let a larger amount with a dose verb log a formula bottle; the verb is a finite past, so since the
    // question rule (design 49b section 3c) it could be a question ("deu 120 de fórmula?") and is refused.
    for (const [text, locale] of [
      ['deu 120 de fórmula', 'pt-BR'],
      ['dei 90 ml de fórmula', 'pt-BR'],
      ['tomou 150 de fórmula', 'pt-BR'],
      ['dei 100 de fórmula infantil', 'pt-BR'],
      ['deu 60 de formula', 'pt-BR'],
      ['dei a mamadeira de 90 de fórmula', 'pt-BR'],
      ['dei 90 de leite artificial', 'pt-BR'],
      ['gave 120 ml of formula', 'en'],
      ['she had 4 ounces of formula', 'en'],
      ['gave her 4 oz of formula', 'en'],
      ['took 90 of formula', 'en'],
    ] as const) {
      refusesWith(text, 'may_be_question', locale);
    }
    for (const text of ['mamadeira de 90 de fórmula', 'mamadeira de 60 ml de fórmula']) {
      expect(tapPlan(context(NOW, []), 'pt-BR', text).outcome.code, text).toBe('bottle_logged');
    }
    expect(tapPlan(context(NOW, []), 'en', '90 ml bottle of formula').outcome.code).toBe(
      'bottle_logged',
    );
  });

  it('"já" and a question tag are questions; past-tense commands may be questions', () => {
    refusesWith('ela ja acordou', 'question');
    refusesWith('ela ja fez xixi', 'question');
    refusesWith('ja dormiu', 'question');
    expect(tapPlan(context(NOW, [sleep()]), 'en', 'she woke up right').outcome).toEqual({
      code: 'not_understood',
      reason: 'question',
    });
    refusesWith('ela acordou', 'may_be_question');
    expect(tapPlan(context(NOW, [sleep()]), 'pt-BR', 'fim do sono').outcome.code).toBe(
      'sleep_ended',
    );
    expect(tapPlan(context(NOW, []), 'en', 'start nursing on the right').outcome.code).toBe(
      'nursing_started',
    );
  });

  it('an order to someone to change a diaper writes nothing; the noun writes', () => {
    for (const text of [
      'troca a fralda de coco',
      'troca a fralda de xixi',
      'trocar a fralda de xixi',
      'troque a fralda suja',
    ]) {
      refusesWith(text, 'instruction');
    }
    refusesWith('change the dirty diaper', 'instruction', 'en');
    refusesWith('change her wet diaper', 'instruction', 'en');
    for (const [text, locale] of [
      ['troca de fralda de xixi', 'pt-BR'],
      ['diaper change wet', 'en'],
    ] as const) {
      expect(tapPlan(context(NOW, []), locale, text).outcome.code, text).toBe('diaper_logged');
    }
    // What was done, said with its past verb, could be a question (design 49b section 3c).
    refusesWith('troquei a fralda de xixi', 'may_be_question');
    refusesWith('trocou a fralda de coco', 'may_be_question');
    refusesWith('changed a wet diaper', 'may_be_question', 'en');
    // The imperatives of pause and resume still work.
    expect(tapPlan(context(NOW, [nursing()]), 'pt-BR', 'pausa a mamada').outcome.code).toBe(
      'timer_paused',
    );
    expect(tapPlan(context(NOW, [sleep(pausedAt)]), 'pt-BR', 'retome o sono').outcome.code).toBe(
      'timer_resumed',
    );
  });

  it('hole (a): a lower alternative that is a sentence of its own refuses; a lone junk word is noise', () => {
    const sentences: [SpeechLocale, string][] = [
      ['pt-BR', 'nebulizei com atrovent'],
      ['pt-BR', 'usei maresis no nariz'],
      ['pt-BR', 'passei daktarin'],
      ['pt-BR', 'usei zorvatex no nariz'],
      ['pt-BR', 'passei zorvatex'],
      ['pt-BR', 'dei o da colica'],
      ['pt-BR', 'dei o da febre'],
      ['en', 'she got her shots today'],
      ['en', 'applied ointment'],
      ['en', 'applied zorvatex'],
    ];
    for (const [locale, text] of sentences) {
      for (const clean of CLEAN[locale]) {
        const ctx = context(NOW, [nursing()]);
        expect(tapPlan(ctx, locale, clean, text).writes, `${clean} / ${text}`).toEqual([]);
      }
    }
    for (const junk of ['hmm', 'zorvatex', 'o', 'ai']) {
      expect(tapPlan(context(NOW, []), 'pt-BR', 'fralda de xixi', junk).outcome.code, junk).toBe(
        'diaper_logged',
      );
    }
  });

  it('pins which of his normal commands tap and speak refuses in every log', () => {
    const logs = [
      context(NOW, []),
      context(NOW, [nursing()]),
      context(NOW, [sleep()]),
      context(NOW, [sleep(pausedAt)]),
      context(NOW, [bottle(pausedAt)]),
      logFor('handsFreeUndo', 'desfazer'),
    ];
    const answers = (c: ReviewCase) =>
      logs.some((ctx) =>
        ANSWERS.has(tapPlanIn(ctx, c.locale as SpeechLocale, 'metric', [c.text]).outcome.code),
      );
    const refused = review.normal
      .filter((c) => !answers(c) && logs.every((ctx) => writesIn(ctx, c).length === 0))
      .map((c) => c.text);
    expect(refused.filter((text) => !NORMAL_ASKS_FIRST.includes(text))).toEqual(NORMAL_REFUSED);
    expect(refused.filter((text) => NORMAL_ASKS_FIRST.includes(text))).toEqual(NORMAL_ASKS_FIRST);
    for (const c of review.normal.filter((n) => NORMAL_ASKS_FIRST.includes(n.text))) {
      const asked = logs.some((ctx) => {
        const outcome = tapPlanIn(ctx, c.locale as SpeechLocale, 'metric', [c.text]).outcome;
        return outcome.code === 'not_understood' && outcome.reason === 'may_be_question';
      });
      expect(asked, c.text).toBe(true);
    }
  });

  it('fix round 2: milk of magnesia and the added names refuse in every position of the list', () => {
    const sentences: [SpeechLocale, string][] = [
      ['pt-BR', 'dei 60 ml de leite de magnésia'],
      ['pt-BR', 'mamadeira de 60 de leite de magnesia'],
      ['en', 'bottle of 60 ml of milk of magnesia'],
      ['en', 'gave 30 ml of milk of magnesia'],
      ['en', 'gave the compounded formula'],
      ...['bactrim', 'novamox', 'hidrafix', 'tamiflu', 'cataflam', 'fluimucil', 'benzetacil']
        .concat(['simeco', 'klaricid', 'manipulado', 'manipulada'])
        .map((name): [SpeechLocale, string] => ['pt-BR', `dei 5 ml de ${name}`]),
      ['pt-BR', 'mamadeira de 120 com o manipulado'],
      ['pt-BR', 'dei 30 da fórmula manipulada'],
    ];
    for (const [locale, text] of sentences) {
      for (const events of [[], [nursing()], [sleep()]]) {
        const ctx = context(NOW, events);
        const clean = CLEAN[locale][0];
        expect(tapPlan(ctx, locale, text).outcome, text).toEqual({
          code: 'not_understood',
          reason: 'medication',
        });
        expect(tapPlan(ctx, locale, text, clean).writes, `${text} / ${clean}`).toEqual([]);
        expect(tapPlan(ctx, locale, clean, text).writes, `${clean} / ${text}`).toEqual([]);
        expect(tapPlan(ctx, locale, clean, clean, text).writes, `third: ${text}`).toEqual([]);
      }
    }
  });

  it('M3: "nenê" is a word for the baby (a subject: the sentence could be a question)', () => {
    refusesWith('o nenê acordou', 'may_be_question');
    refusesWith('nenê dormiu', 'may_be_question');
  });
});

/* ---------- the tap vectors ---------- */

interface VectorCase {
  id: string;
  locale: string;
  units?: string;
  running?: { nursing?: boolean; sleep?: boolean };
  text: string;
  expect: Partial<HandsFreeCommand> & { kind?: string };
}

/**
 * Command vectors of the tap parser that tap and speak now refuses (docs/design/49b section 3a), with the reason. The
 * parser vectors themselves are unchanged (voice/commandParser.test.ts); this is what the pipeline does with them.
 */
const TAP_REFUSES: Readonly<Record<string, TapReason>> = {
  'pt-09': 'state',
  'en-03': 'side_alone',
  'pt-num-06': 'small_bottle',
  'pt-num-08': 'large_bottle',
  'pt-num-12': 'bottle_word',
  'pt-num-18': 'conflict',
  'pt-var-03': 'state',
  'pt-var-04': 'state',
  'pt-var-09': 'side_alone',
  'pt-var-10': 'side_alone',
  'pt-var-11': 'side_alone',
  'pt-var-13': 'state',
  'pt-var-14': 'state',
  'pt-run-01': 'bare_stop',
  'pt-run-02': 'bare_stop',
  'en-var-01': 'state',
  'en-var-02': 'state',
  'en-var-09': 'side_alone',
  'en-var-15': 'side_alone',
  'en-run-01': 'bare_stop',
  'en-run-02': 'bare_stop',
  'hf-34': 'bare_stop',
  'hf-52': 'bare_stop',
};

/**
 * Command vectors worded as a statement that could be a question asked without its mark ("dormiu", "she woke up"):
 * refused (`may_be_question`, design 49b section 3c), where the wake mode asks a spoken "sim".
 */
const TAP_ASKS_FIRST: readonly string[] = [
  'pt-08',
  'pt-10',
  'pt-11',
  'pt-12',
  'pt-13',
  'pt-14',
  'pt-15',
  'en-06',
  'en-07',
  'pt-num-15',
  'pt-var-01',
  'pt-var-02',
  'pt-var-05',
  'pt-var-06',
  'pt-var-07',
  'pt-var-08',
  'pt-var-12',
  'pt-var-15',
  'pt-var-16',
  'pt-var-18',
  'pt-var-20',
  'pt-var-21',
  'pt-var-24',
  'pt-var-27',
  'pt-var-28',
  'pt-var-29',
  'pt-run-05',
  'en-num-05',
  'en-var-03',
  'en-var-04',
  'en-var-05',
  'en-var-11',
  'en-var-12',
  'en-var-13',
  // "diaper both": what the diaper holds said after the noun (fix round 2).
  'en-var-14',
  'en-var-16',
  'hf-78',
  'hf-82',
];

describe('the tap vectors through tap and speak', () => {
  const commands = (vectors.cases as VectorCase[]).filter((c) => c.expect.kind !== undefined);

  it('reads every command vector as before, except the ones listed', () => {
    // Five question vectors read as the last-sleep question since design 51 section 18 (155 before).
    expect(commands).toHaveLength(160);
    const refused: Record<string, string> = {};
    for (const c of commands) {
      const events = [
        ...(c.running?.nursing ? [nursing()] : []),
        ...(c.running?.sleep ? [sleep()] : []),
      ];
      const understood = understand(heard(c.text), {
        locale: c.locale as SpeechLocale,
        units: (c.units ?? 'metric') as 'metric' | 'us',
        events,
        types: context(NOW, []).types,
      });
      if (understood.ok) {
        expect(understood.command, c.id).toEqual(c.expect);
      } else {
        expect(understood.outcome.code, c.id).toBe('not_understood');
        refused[c.id] =
          understood.outcome.code === 'not_understood' ? understood.outcome.reason : '';
      }
    }
    expect(refused).toEqual({
      ...TAP_REFUSES,
      ...Object.fromEntries(TAP_ASKS_FIRST.map((id) => [id, 'may_be_question'])),
    });
  });
});

/* ---------- what still writes ---------- */

type Case = [string, SpeechLocale, BabyEvent[], string];

/** Normal commands that must still write (the outcome code). */
const POSITIVE: Case[] = [
  ['mamadeira de 120 ml', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 90', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de cento e cinquenta', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 60 ml de fórmula', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 100 de leite materno', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 21', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 300', 'pt-BR', [], 'bottle_logged'],
  ['peito esquerdo', 'pt-BR', [], 'nursing_started'],
  ['começa no peito direito', 'pt-BR', [], 'nursing_started'],
  ['fim da mamada', 'pt-BR', [nursing(own, { createdBy: ME })], 'nursing_stopped'],
  ['terminar a mamada', 'pt-BR', [nursing()], 'nursing_stopped'],
  ['início do sono', 'pt-BR', [], 'sleep_started'],
  ['começa a soneca', 'pt-BR', [], 'sleep_started'],
  ['fim do sono', 'pt-BR', [sleep()], 'sleep_ended'],
  ['fim da soneca', 'pt-BR', [sleep()], 'sleep_ended'],
  ['fralda de xixi', 'pt-BR', [], 'diaper_logged'],
  ['fralda de cocô', 'pt-BR', [], 'diaper_logged'],
  ['xixi e cocô', 'pt-BR', [], 'diaper_logged'],
  ['pausar a mamada', 'pt-BR', [nursing()], 'timer_paused'],
  ['pausa', 'pt-BR', [sleep()], 'timer_paused'],
  ['retomar o sono', 'pt-BR', [sleep(pausedAt)], 'timer_resumed'],
  ['continuar a mamadeira', 'pt-BR', [bottle(pausedAt)], 'timer_resumed'],
  ['bottle of 120 ml', 'en', [], 'bottle_logged'],
  ['90 ml bottle of formula', 'en', [], 'bottle_logged'],
  ['left breast', 'en', [], 'nursing_started'],
  ['start nursing on the right', 'en', [], 'nursing_started'],
  ['stop nursing', 'en', [nursing()], 'nursing_stopped'],
  ['end nursing', 'en', [nursing()], 'nursing_stopped'],
  ['asleep', 'en', [], 'sleep_started'],
  ['start nap', 'en', [], 'sleep_started'],
  ['end of sleep', 'en', [sleep()], 'sleep_ended'],
  ['pause the feed', 'en', [nursing()], 'timer_paused'],
  ['breastfeed', 'en', [], 'nursing_started'],
  ['wet diaper', 'en', [], 'diaper_logged'],
  ['dirty diaper', 'en', [], 'diaper_logged'],
  ['pause nursing', 'en', [nursing()], 'timer_paused'],
  ['resume', 'en', [sleep(pausedAt)], 'timer_resumed'],
];

describe('normal commands still write', () => {
  it.each(POSITIVE)('"%s" (%s)', (text, locale, events, code) => {
    const plan = tapPlan(context(NOW, events), locale, text);
    expect(plan.outcome.code).toBe(code);
    expect(plan.writes.length).toBeGreaterThan(0);
  });

  it('writes with a recogniser list of variants of the same command', () => {
    const plan = tapPlan(
      context(NOW, []),
      'pt-BR',
      'mamadeira de 120 ml',
      'mamadeira de 120',
      'hmm',
    );
    expect(plan.outcome.code).toBe('bottle_logged');
  });
});

/* ---------- every advertised phrase ---------- */

const at = (catalog: unknown, key: string): string => {
  const value = key.split('.').reduce<unknown>((node, part) => {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    return (node as Record<string, unknown>)[part];
  }, catalog);
  return typeof value === 'string' ? value : '';
};

/** A log where the phrase of `say` can act. */
function logFor(say: string, text: string): HandsFreeContext {
  const target = /mamadeira|bottle/i.test(text)
    ? 'bottle'
    : /sono|sleep/i.test(text)
      ? 'sleep'
      : 'nursing';
  const timer = (paused: boolean) => {
    const extra = paused ? pausedAt : {};
    if (target === 'bottle') return bottle(extra);
    if (target === 'sleep') return sleep(extra);
    return nursing(extra);
  };
  if (say === 'handsFreeNursingStop') return context(NOW, [nursing()]);
  if (say === 'handsFreeSleepEnd') return context(NOW, [sleep()]);
  if (say === 'handsFreePause') return context(NOW, [timer(false)]);
  if (say === 'handsFreeResume') return context(NOW, [timer(true)]);
  if (say === 'handsFreeLastFeed' || say === 'handsFreeMilkToday') {
    return context(NOW, [{ ...bottle(), endedAt: NOW.toISOString() }]);
  }
  if (say === 'handsFreeUndo') {
    const diaper = entry(
      DIAPER_TYPE.id,
      new Date(NOW.getTime() - 5 * MIN),
      { createdBy: null, endedAt: NOW.toISOString() },
      { content: 'WET', via: 'handsfree' },
    );
    return context(NOW, [diaper], {
      last: {
        kind: 'created',
        account: ACCOUNT,
        babyId: BABY,
        eventId: diaper.id,
        entry: 'diaper',
        at: diaper.startedAt,
        stamp: diaper.updatedAt,
      },
      lastStored: diaper,
    });
  }
  return context(NOW, []);
}

const ANSWERS = new Set([
  'last_feed',
  'milk_today',
  'no_feeds',
  'no_milk_today',
  'last_diaper',
  'no_diapers',
  'last_sleep',
  'no_sleeps',
]);

describe('every phrase the voice commands page advertises logs or answers', () => {
  const says = Object.keys(
    (enCatalog as unknown as { voiceCommands: { say: Record<string, string> } }).voiceCommands.say,
  ).filter((key) => key.startsWith('handsFree') && key !== 'handsFreeNoMedication');

  it.each(
    says.flatMap((say) =>
      (
        [
          [enCatalog, 'en'],
          [ptBRCatalog, 'pt-BR'],
        ] as const
      ).flatMap(([catalog, locale]) =>
        [...at(catalog, `voiceCommands.say.${say}`).matchAll(/“([^”]+)”/g)].map(
          (m) => [say, locale, m[1]] as const,
        ),
      ),
    ),
  )('%s %s "%s"', (say, locale, text) => {
    const plan = tapPlan(logFor(say, text), locale, text);
    const code = plan.outcome.code;
    expect(WRITTEN.has(code) || ANSWERS.has(code), code).toBe(true);
  });

  it('advertises in-screen examples that write', () => {
    for (const [catalog, locale] of [
      [enCatalog, 'en'],
      [ptBRCatalog, 'pt-BR'],
    ] as const) {
      const hint = at(catalog, 'voiceLab.tryIt.hint');
      const examples = [...hint.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
      expect(examples.length).toBeGreaterThan(2);
      for (const text of examples.filter((e) => !/^(undo|desfazer)$/.test(e))) {
        expect(WRITTEN.has(tapPlan(context(NOW, []), locale, text).outcome.code), text).toBe(true);
      }
    }
  });
});

/* ---------- the tier B cases of the wake mode ---------- */

describe('what the wake mode asks about first: refused, or written as approved', () => {
  const empty = context(NOW, []);

  it('refuses a bottle of 20 ml or less, saying to add it in the app', () => {
    for (const text of [
      'mamadeira de 20',
      'mamadeira de 5 ml',
      'mamadeira de dez',
      'bottle of 15 ml',
    ]) {
      const locale = text.startsWith('bottle') ? 'en' : 'pt-BR';
      expect(tapPlan(empty, locale, text)).toEqual({
        outcome: { code: 'not_understood', reason: 'small_bottle' },
        writes: [],
        remember: null,
      });
    }
    const plan = planHandsFree({ kind: 'bottle', amountMl: 20, content: null }, empty);
    expect(tapGate(plan, empty, { amountsAgree: true, statement: false }).outcome).toEqual({
      code: 'not_understood',
      reason: 'small_bottle',
    });
  });

  it('refuses a bottle above 300 ml', () => {
    expect(tapPlan(empty, 'pt-BR', 'mamadeira de 350').outcome).toEqual({
      code: 'not_understood',
      reason: 'large_bottle',
    });
    const plan = planHandsFree({ kind: 'bottle', amountMl: 301, content: null }, empty);
    expect(tapGate(plan, empty, { amountsAgree: true, statement: false }).writes).toEqual([]);
  });

  it('refuses an n-best list that names more than one amount', () => {
    expect(tapPlan(empty, 'pt-BR', 'mamadeira de 120', 'mamadeira de 150').outcome).toEqual({
      code: 'not_understood',
      reason: 'amounts_disagree',
    });
    const plan = planHandsFree({ kind: 'bottle', amountMl: 120, content: null }, empty);
    expect(tapGate(plan, empty, { amountsAgree: false, statement: false }).writes).toEqual([]);
  });

  it('refuses a timed bottle the same way', () => {
    const timed = { ...empty, timeBottles: true };
    expect(tapPlan(timed, 'pt-BR', 'mamadeira de 15').writes).toEqual([]);
    expect(tapPlan(timed, 'pt-BR', 'mamadeira de 120').outcome.code).toBe('bottle_started');
  });

  it('still stops, pauses and resumes a timer someone else started (policies 19 and 20)', () => {
    expect(tapPlan(context(NOW, [nursing()]), 'pt-BR', 'fim da mamada').outcome.code).toBe(
      'nursing_stopped',
    );
    expect(
      tapPlan(context(NOW, [sleep({ via: 'alexa' })]), 'pt-BR', 'fim do sono').outcome.code,
    ).toBe('sleep_ended');
    expect(tapPlan(context(NOW, [nursing()]), 'pt-BR', 'pausar a mamada').outcome.code).toBe(
      'timer_paused',
    );
  });

  it('still undoes its own last entry (policy 19)', () => {
    const plan = tapPlan(logFor('handsFreeUndo', 'desfazer'), 'pt-BR', 'desfazer');
    expect(plan.outcome.code).toBe('undone');
    expect(plan.writes).toEqual([{ op: 'delete', id: expect.any(String) }]);
  });

  it('decides every tier B reason (a new one does not compile until it is decided)', () => {
    expect(Object.keys(TAP_TIER_B).sort()).toEqual(
      [
        'added_phrase',
        'always_ask',
        'amounts_disagree',
        'duplicate',
        'heard_loosely',
        'large_bottle',
        'may_be_question',
        'medication',
        'noisy',
        'others_entry',
        'small_bottle',
        'undo',
      ].sort(),
    );
    const writes = Object.entries(TAP_TIER_B)
      .filter(([, refusal]) => refusal === null)
      .map(([reason]) => reason);
    expect(writes.sort()).toEqual(['others_entry', 'undo']);
  });
});

/* ---------- what the person reads ---------- */

/** Every reason tap and speak gives (the record fails to compile when one is missing or unknown). */
const REASONS = {
  empty: true,
  no_intent: true,
  negation: true,
  question: true,
  report: true,
  time: true,
  conflict: true,
  stray_number: true,
  ambiguous_amount: true,
  content_conflict: true,
  invalid_number: true,
  diaper_kind: true,
  no_running: true,
  medication: true,
  delete: true,
  undo_alone: true,
  pause_alone: true,
  unknown_word: true,
  state: true,
  bottle_word: true,
  fragment: true,
  bare_stop: true,
  count: true,
  cut_number: true,
  side_alone: true,
  alternatives_disagree: true,
  small_bottle: true,
  large_bottle: true,
  amounts_disagree: true,
  cut_short: true,
  formula_dose: true,
  instruction: true,
  may_be_question: true,
} satisfies Record<TapReason, true>;

describe('every refusal has a sentence in both languages', () => {
  beforeAll(() => loadLocale('pt-BR'));

  it.each(Object.keys(REASONS) as TapReason[])('%s', (reason) => {
    for (const locale of ['en', 'pt-BR'] as const) {
      const catalog = locale === 'en' ? enCatalog : ptBRCatalog;
      expect(at(catalog, `voiceLab.reason.${reason}`), `${locale} ${reason}`).not.toBe('');
      const text = outcomeText({ code: 'not_understood', reason }, locale, 'metric', NOW);
      // Never the raw code or the catalog key (what i18next shows for a missing one), never a placeholder left.
      expect(text).not.toMatch(/\{\{|voiceLab\.|_/);
    }
  });

  it("says the limits in the person's units and what to say instead", () => {
    expect(
      outcomeText({ code: 'not_understood', reason: 'small_bottle' }, 'pt-BR', 'metric', NOW),
    ).toMatch(/20 ml/);
    expect(
      outcomeText({ code: 'not_understood', reason: 'large_bottle' }, 'en', 'metric', NOW),
    ).toMatch(/300 ml/);
    expect(
      outcomeText({ code: 'not_understood', reason: 'bare_stop' }, 'pt-BR', 'metric', NOW),
    ).toContain('fim da mamada');
    expect(
      outcomeText({ code: 'not_understood', reason: 'side_alone' }, 'pt-BR', 'metric', NOW),
    ).toContain('peito direito');
    expect(
      outcomeText({ code: 'not_understood', reason: 'bottle_word' }, 'pt-BR', 'metric', NOW),
    ).toContain('mamadeira de 120');
  });
});
