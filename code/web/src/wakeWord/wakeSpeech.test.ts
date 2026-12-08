import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import enCoreCatalog from '../i18n/locales/en/wakeCore.json';
import enCatalog from '../i18n/locales/en/wakeWord.json';
import ptCoreCatalog from '../i18n/locales/pt-BR/wakeCore.json';
import ptCatalog from '../i18n/locales/pt-BR/wakeWord.json';
import { loadLocale } from '../i18n/i18n';
import type { HandsFreeOutcome } from '../handsFree/handsFreeRules';
import { WAKE_CONFIGS, WAKE_LANGUAGES, type WakeLanguage } from '../handsFree/wakeConfig';
import type { UnitSystem } from '../units/system';
import { coreSpeechText } from './core/coreSpeechText';
import { pageSpeechText } from './pageSpeechText';
import {
  CORE_SENTENCES,
  WAKE_REASONS,
  askSpeech,
  controlSpeech,
  coreSpeech,
  endsWithConfirmWord,
  infoSpeech,
  loggedSpeech,
  medicationNotice,
  medicationWarning,
  namesWakeWord,
  refusedSpeech,
  safeRefusal,
  spokenNumber,
  temperatureAsk,
  twinAskSpeech,
  type SpeechContext,
  type SpeechText,
} from './wakeSpeech';

/*
 * The spoken sentences of the wake word mode (docs/design/51-wake-word.md sections 3.6 and 4.2): every outcome and
 * every refusal reason has a short sentence in both languages; none says the wake word, a wake phrase or a spelling
 * (native SelfWake would refuse it and the phone would wake on its own voice); no question ends with a confirm word;
 * no sentence names the baby, a medicine or gives advice.
 */

const AT = '2026-11-28T09:30:00.000Z';
const NOW = new Date('2026-11-28T10:00:00.000Z');

const WRITTEN: HandsFreeOutcome[] = [
  { code: 'bottle_logged', at: AT, amountMl: 120, content: null },
  { code: 'bottle_logged', at: AT, amountMl: 90, content: 'formula' },
  { code: 'bottle_logged', at: AT, amountMl: 150, content: 'breast_milk' },
  { code: 'bottle_started', at: AT, amountMl: 120, content: null },
  { code: 'nursing_started', at: AT, side: 'left' },
  { code: 'nursing_started', at: AT, side: 'right' },
  { code: 'nursing_stopped', at: AT, leftSeconds: 600, rightSeconds: 300 },
  { code: 'sleep_started', at: AT, sleepKind: 'nap' },
  { code: 'sleep_started', at: AT, sleepKind: 'night' },
  { code: 'sleep_ended', at: AT, minutes: 95 },
  ...(['wet', 'dirty', 'both'] as const).map((diaper) => ({
    code: 'diaper_logged' as const,
    at: AT,
    diaper,
  })),
  { code: 'medication_logged', at: AT },
  ...(['bottle', 'nursing', 'sleep', 'diaper', 'medication'] as const).map((entry) => ({
    code: 'undone' as const,
    entry,
    at: AT,
  })),
  ...(['nursing', 'bottle', 'sleep', 'waking'] as const).flatMap((timer) => [
    { code: 'timer_paused' as const, at: AT, timer },
    { code: 'timer_resumed' as const, at: AT, timer },
  ]),
];

const READ: HandsFreeOutcome[] = [
  { code: 'last_feed', at: AT, running: false, method: 'bottle', amountMl: 120, side: null },
  { code: 'last_feed', at: AT, running: false, method: 'breast', amountMl: null, side: 'left' },
  { code: 'last_feed', at: AT, running: false, method: 'breast', amountMl: null, side: null },
  { code: 'last_feed', at: AT, running: true, method: 'breast', amountMl: null, side: 'right' },
  { code: 'last_feed', at: AT, running: true, method: 'bottle', amountMl: 90, side: null },
  { code: 'last_feed', at: AT, running: false, method: 'other', amountMl: null, side: null },
  { code: 'no_feeds' },
  { code: 'milk_today', drunkMl: 400, preparedMl: 450 },
  { code: 'milk_today', drunkMl: 400, preparedMl: 400 },
  { code: 'no_milk_today' },
  // The last-diaper and last-sleep questions (design 51 section 18).
  ...(['wet', 'dirty', 'both', 'other'] as const).map((diaper) => ({
    code: 'last_diaper' as const,
    at: AT,
    diaper,
    asked: null,
  })),
  { code: 'last_diaper', at: AT, diaper: 'dirty', asked: 'dirty' },
  { code: 'last_diaper', at: AT, diaper: 'both', asked: 'dirty' },
  { code: 'last_diaper', at: AT, diaper: 'both', asked: 'wet' },
  { code: 'last_diaper', at: AT, diaper: 'both', asked: 'both' },
  ...([null, 'wet', 'dirty', 'both'] as const).map((asked) => ({
    code: 'no_diapers' as const,
    asked,
  })),
  { code: 'last_sleep', at: AT, endedAt: null, sleepKind: 'nap' },
  { code: 'last_sleep', at: AT, endedAt: null, sleepKind: 'night' },
  { code: 'last_sleep', at: '2026-11-28T07:00:00.000Z', endedAt: AT, sleepKind: 'nap' },
  { code: 'last_sleep', at: '2026-11-27T23:00:00.000Z', endedAt: AT, sleepKind: 'night' },
  { code: 'no_sleeps' },
  // The medicine reminders (design 51 section 18.7): each ends with the notice, which alone passes the cap.
  { code: 'medication_reminder', due: 0, nextAt: null },
  { code: 'medication_reminder', due: 0, nextAt: '2026-11-28T20:00:00.000Z' },
  { code: 'medication_reminder', due: 1, nextAt: null },
  { code: 'medication_reminder', due: 2, nextAt: '2026-11-28T20:00:00.000Z' },
  { code: 'reminder_unknown' },
];

const NOTHING: HandsFreeOutcome[] = [
  { code: 'needs_amount' },
  { code: 'out_of_range', amountMl: 900 },
  { code: 'ambiguous' },
  { code: 'low_confidence' },
  { code: 'not_allowed' },
  { code: 'not_available' },
  { code: 'invalid' },
  { code: 'sleep_already_running', at: AT },
  { code: 'nursing_already_running', at: AT },
  { code: 'no_running_sleep' },
  { code: 'several_running_sleeps', count: 2 },
  { code: 'no_running_nursing' },
  { code: 'several_running_nursing', count: 2 },
  { code: 'locked' },
  { code: 'stop_changes_entry' },
  { code: 'needs_details' },
  { code: 'nothing_to_undo' },
  { code: 'undo_stop' },
  { code: 'undo_expired' },
  { code: 'undo_edited' },
  { code: 'undo_not_own' },
  { code: 'undo_pause' },
  { code: 'pause_nothing_running', target: null },
  { code: 'already_paused', timer: 'sleep', at: AT },
  { code: 'not_paused', timer: 'other', at: AT },
  { code: 'none_to_pause', target: 'sleep' },
  { code: 'none_to_resume', target: 'nursing' },
  { code: 'several_timers', command: 'pause', target: null, count: 2 },
  { code: 'pause_unsupported' },
  { code: 'pause_changes_entry' },
  { code: 'no_medicine' },
  { code: 'several_medicines' },
  { code: 'medicine_per_kg' },
];

const HOST = ['changed', 'noBaby', 'notReady', 'clock', 'consent_required'] as const;

function sentences(
  language: WakeLanguage,
  units: UnitSystem,
  text: SpeechText = pageSpeechText,
  now: Date = NOW,
): { kind: string; text: string }[] {
  const context: SpeechContext = { language, units, now, text };
  const all: { kind: string; text: string }[] = [];
  for (const outcome of WRITTEN) {
    all.push({ kind: 'logged', text: loggedSpeech(outcome, context) as string });
    all.push({ kind: 'ask', text: askSpeech(outcome, context) as string });
    all.push({ kind: 'twin', text: twinAskSpeech(outcome, context) as string });
  }
  for (const outcome of READ)
    all.push({ kind: 'info', text: infoSpeech(outcome, context) as string });
  for (const outcome of NOTHING)
    all.push({ kind: 'refused', text: refusedSpeech(outcome, context) });
  for (const reason of [
    ...WAKE_REASONS,
    'small_bottle',
    'large_bottle',
    'amounts_disagree',
  ] as const) {
    all.push({ kind: 'refused', text: refusedSpeech({ code: 'not_understood', reason }, context) });
  }
  for (const code of HOST) all.push({ kind: 'refused', text: refusedSpeech({ code }, context) });
  all.push({ kind: 'refused', text: safeRefusal(context) });
  all.push({ kind: 'control', text: controlSpeech('pause', 30, context) });
  all.push({ kind: 'control', text: controlSpeech('stop', 30, context) });
  all.push({ kind: 'ask', text: temperatureAsk(38.5, context) });
  for (const sentence of CORE_SENTENCES) {
    all.push({ kind: `core.${sentence}`, text: coreSpeech(sentence, context, { minutes: 30 }) });
  }
  return all;
}

beforeAll(async () => {
  await loadLocale('pt-BR');
});

describe.each(
  WAKE_LANGUAGES.flatMap((language) =>
    (['metric', 'us'] as const).map((units) => [language, units] as const),
  ),
)('the wake sentences in %s (%s units)', (language, units) => {
  it('exist for every outcome and reason, short, in the session language', () => {
    const notice = medicationNotice({ language, text: pageSpeechText });
    const warning = medicationWarning({ language, text: pageSpeechText });
    for (const { text: said } of sentences(language, units)) {
      expect(typeof said).toBe('string');
      // A medicine reminder answer may pass the cap only by its notice, and a dose question only by its warning,
      // which are never shortened (design 51 18.7).
      const ended = said.endsWith(` ${notice}`) ? said.slice(0, -notice.length - 1) : said;
      const text = ended.startsWith(`${warning} `) ? ended.slice(warning.length + 1) : ended;
      expect(text.length).toBeGreaterThan(5);
      expect(text.length).toBeLessThanOrEqual(110);
      expect(text).not.toMatch(/wakeWord\.|\{\{/);
    }
  });

  it('never say the wake word, a wake phrase or a spelling of it, in either language', () => {
    for (const { text } of sentences(language, units)) {
      for (const other of WAKE_LANGUAGES)
        expect(namesWakeWord(text, WAKE_CONFIGS[other]), text).toBe(false);
    }
  });

  it('never end a question with a confirm word (the echo guard)', () => {
    const warning = medicationWarning({ language, text: pageSpeechText });
    expect(endsWithConfirmWord(warning, WAKE_CONFIGS[language]), warning).toBe(false);
    for (const { kind, text } of sentences(language, units).filter((s) => s.kind === 'ask')) {
      expect(endsWithConfirmWord(text, WAKE_CONFIGS[language]), `${kind}: ${text}`).toBe(false);
      // The instruction comes first, after the warning of a medicine dose.
      const asked = text.startsWith(`${warning} `) ? text.slice(warning.length + 1) : text;
      expect(asked.startsWith(language === 'pt-BR' ? 'Diga sim para' : 'Say yes to')).toBe(true);
    }
    // A repeat says what was just logged, then the instruction (never ending with a confirm word either).
    for (const { text } of sentences(language, units).filter((s) => s.kind === 'twin')) {
      expect(endsWithConfirmWord(text, WAKE_CONFIGS[language]), text).toBe(false);
      expect(text).toContain(language === 'pt-BR' ? 'Diga sim para' : 'Say yes to');
    }
  });

  it('name no baby and no medicine, and give no advice', () => {
    // The notice says these are not recommendations: it is the one sentence that names the word.
    const notice = medicationNotice({ language, text: pageSpeechText });
    for (const { text: said } of sentences(language, units)) {
      const text = said.replace(notice, '');
      expect(text).not.toMatch(/Lia\b|paracetamol|dipirona|ibuprofen|tylenol|novalgina/i);
      expect(text).not.toMatch(/should|recommend|deveria|recomend/i);
    }
  });
});

const page = (language: WakeLanguage) => ({ language, text: pageSpeechText });

describe('wake sentence helpers', () => {
  it('say the temperature confirmation as the design asks', () => {
    expect(temperatureAsk(38.5, page('pt-BR'))).toBe(
      'Diga sim para anotar a temperatura de 38 vírgula 5 graus.',
    );
    expect(temperatureAsk(38.5, page('en'))).toBe('Say yes to log a temperature of 38.5 degrees.');
    expect(spokenNumber(1200, page('pt-BR'))).toBe('1200');
  });

  it('match the native checks: the wake word and a confirm word at the end are caught', () => {
    expect(namesWakeWord('Abra o Lotties.', WAKE_CONFIGS['pt-BR'])).toBe(true);
    expect(namesWakeWord('Mamadeira de 120 ml no lote.', WAKE_CONFIGS['pt-BR'])).toBe(true);
    expect(namesWakeWord("Ask Lottie's friend", WAKE_CONFIGS.en)).toBe(true);
    expect(namesWakeWord('That was a lot easier.', WAKE_CONFIGS.en)).toBe(false);
    expect(namesWakeWord('lot ease', WAKE_CONFIGS.en)).toBe(true);
    expect(
      endsWithConfirmWord('Temperatura de 38 graus. Confirma? Diga sim.', WAKE_CONFIGS['pt-BR']),
    ).toBe(true);
    expect(endsWithConfirmWord('Log 38.5 degrees? Say yes.', WAKE_CONFIGS.en)).toBe(true);
  });

  it("say the iPhone's own sentences as the design gives them (wakeCore.speech)", () => {
    expect(coreSpeech('notConfirmed', page('pt-BR'))).toBe('Não anotei.');
    expect(coreSpeech('notConfirmed', page('en'))).toBe("Okay, I didn't log it.");
    expect(coreSpeech('openApp', page('pt-BR'))).toBe(
      'Não consegui anotar agora. Abra o aplicativo.',
    );
    expect(coreSpeech('openApp', page('en'))).toBe(
      "Sorry, I couldn't log that right now. Please open the app.",
    );
    expect(Object.keys(enCoreCatalog.wakeCore.speech).sort()).toEqual([...CORE_SENTENCES].sort());
    expect(Object.keys(ptCoreCatalog.wakeCore.speech).sort()).toEqual([...CORE_SENTENCES].sort());
  });

  it('give a sentence to every reason of the parser in the catalogs', () => {
    const reasons = (catalog: typeof enCatalog) =>
      Object.keys(catalog.wakeWord.speech.refused.reason).sort();
    expect(reasons(enCatalog)).toEqual(reasons(ptCatalog as typeof enCatalog));
    for (const reason of WAKE_REASONS) expect(reasons(enCatalog)).toContain(reason);
  });
});

describe("T10 D3: the core's words equal the page's (Android's sentences unchanged)", () => {
  // Several clocks: a morning, an evening, the turn of a day and of a year, a feed days and minutes away.
  const CLOCKS = [
    NOW,
    new Date('2026-11-28T23:59:00.000Z'),
    new Date('2026-12-31T23:30:00.000Z'),
    new Date('2027-01-01T00:10:00.000Z'),
    new Date('2026-11-28T09:30:30.000Z'),
    new Date('2026-12-05T09:30:00.000Z'),
  ];

  it.each(
    WAKE_LANGUAGES.flatMap((language) =>
      (['metric', 'us'] as const).map((units) => [language, units] as const),
    ),
  )('renders every sentence the same with both backends (%s, %s units)', (language, units) => {
    for (const now of CLOCKS) {
      expect(sentences(language, units, coreSpeechText, now)).toEqual(
        sentences(language, units, pageSpeechText, now),
      );
    }
  });

  it('writes relative times, times and numbers as Intl does, in both languages', () => {
    const base = Date.parse('2026-11-28T12:00:00.000Z');
    const deltas = [
      ...Array.from({ length: 240 }, (_, i) => (i - 120) * 60_000),
      ...Array.from({ length: 100 }, (_, i) => (i - 50) * 3_600_000),
      ...Array.from({ length: 80 }, (_, i) => (i - 40) * 86_400_000),
      29_999,
      30_000,
      -30_000,
      -29_999,
      59.5 * 60_000,
      -59.5 * 60_000,
      23.5 * 3_600_000,
      -1500 * 86_400_000,
      -15_000 * 86_400_000,
    ];
    for (const language of WAKE_LANGUAGES) {
      for (const delta of deltas) {
        expect(coreSpeechText.relative(base + delta, base, language), `${language} ${delta}`).toBe(
          pageSpeechText.relative(base + delta, base, language),
        );
      }
      for (let minute = 0; minute < 24 * 60; minute += 7) {
        const iso = new Date(2026, 10, 28, 0, minute).toISOString();
        expect(coreSpeechText.time(iso, language)).toBe(pageSpeechText.time(iso, language));
      }
      for (const value of [
        0, 1, 1.25, 1.35, 2.5, 4.05, 37.95, 38.45, 38.5, 99.99, 120, 1200, 0.05, 0.95, 9.95, 99.95,
        1.005, 2.675, 37.25,
      ]) {
        for (const digits of [0, 1, 2]) {
          expect(coreSpeechText.number(value, language, digits), `${value} ${digits}`).toBe(
            pageSpeechText.number(value, language, digits),
          );
        }
      }
      for (const count of [0, 1, 2, 5, 11, 21, 100, 101]) {
        for (const key of [
          'wakeWord.speech.ml',
          'wakeWord.speech.minutes',
          'wakeWord.speech.hours',
        ]) {
          expect(coreSpeechText.t(key, { count, lng: language })).toBe(
            pageSpeechText.t(key, { count, lng: language }),
          );
        }
      }
    }
  });
});

describe('the text backend is injected (design 51 D3)', () => {
  it('keeps wakeSpeech.ts free of the app i18n and of Intl, so the core can bundle it', () => {
    const source = readFileSync(path.resolve(__dirname, 'wakeSpeech.ts'), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/i18n\//);
    expect(source).not.toMatch(/\bIntl\./);
  });
});
