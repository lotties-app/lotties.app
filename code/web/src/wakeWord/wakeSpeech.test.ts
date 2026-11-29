import { beforeAll, describe, expect, it } from 'vitest';
import enCatalog from '../i18n/locales/en/wakeWord.json';
import ptCatalog from '../i18n/locales/pt-BR/wakeWord.json';
import { loadLocale } from '../i18n/i18n';
import type { HandsFreeOutcome } from '../handsFree/handsFreeRules';
import { WAKE_CONFIGS, WAKE_LANGUAGES, type WakeLanguage } from '../handsFree/wakeConfig';
import type { UnitSystem } from '../units/system';
import {
  WAKE_REASONS,
  askSpeech,
  controlSpeech,
  endsWithConfirmWord,
  infoSpeech,
  loggedSpeech,
  namesWakeWord,
  refusedSpeech,
  safeRefusal,
  spokenNumber,
  temperatureAsk,
  twinAskSpeech,
  type SpeechContext,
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
  ...(['bottle', 'nursing', 'sleep', 'diaper'] as const).map((entry) => ({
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
];

const HOST = ['changed', 'noBaby', 'notReady', 'clock', 'consent_required'] as const;

function sentences(language: WakeLanguage, units: UnitSystem): { kind: string; text: string }[] {
  const context: SpeechContext = { language, units, now: NOW };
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
  all.push({ kind: 'refused', text: safeRefusal(language) });
  all.push({ kind: 'control', text: controlSpeech('pause', 30, language) });
  all.push({ kind: 'control', text: controlSpeech('stop', 30, language) });
  all.push({ kind: 'ask', text: temperatureAsk(38.5, language) });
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
    for (const { text } of sentences(language, units)) {
      expect(typeof text).toBe('string');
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
    for (const { kind, text } of sentences(language, units).filter((s) => s.kind === 'ask')) {
      expect(endsWithConfirmWord(text, WAKE_CONFIGS[language]), `${kind}: ${text}`).toBe(false);
      // The instruction comes first.
      expect(text.startsWith(language === 'pt-BR' ? 'Diga sim para' : 'Say yes to')).toBe(true);
    }
    // A repeat says what was just logged, then the instruction (never ending with a confirm word either).
    for (const { text } of sentences(language, units).filter((s) => s.kind === 'twin')) {
      expect(endsWithConfirmWord(text, WAKE_CONFIGS[language]), text).toBe(false);
      expect(text).toContain(language === 'pt-BR' ? 'Diga sim para' : 'Say yes to');
    }
  });

  it('name no baby and no medicine, and give no advice', () => {
    for (const { text } of sentences(language, units)) {
      expect(text).not.toMatch(/Lia\b|paracetamol|dipirona|ibuprofen|tylenol|novalgina/i);
      expect(text).not.toMatch(/should|recommend|deveria|recomend/i);
    }
  });
});

describe('wake sentence helpers', () => {
  it('say the temperature confirmation as the design asks', () => {
    expect(temperatureAsk(38.5, 'pt-BR')).toBe(
      'Diga sim para anotar a temperatura de 38 vírgula 5 graus.',
    );
    expect(temperatureAsk(38.5, 'en')).toBe('Say yes to log a temperature of 38.5 degrees.');
    expect(spokenNumber(1200, 'pt-BR')).toBe('1200');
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

  it('give a sentence to every reason of the parser in the catalogs', () => {
    const reasons = (catalog: typeof enCatalog) =>
      Object.keys(catalog.wakeWord.speech.refused.reason).sort();
    expect(reasons(enCatalog)).toEqual(reasons(ptCatalog as typeof enCatalog));
    for (const reason of WAKE_REASONS) expect(reasons(enCatalog)).toContain(reason);
  });
});
