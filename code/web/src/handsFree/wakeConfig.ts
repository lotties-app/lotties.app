/**
 * The wake word mode's data (docs/design/51-wake-word.md sections 2.3, 2.5, 4.1, 6.7 and 15), kept as versioned JSON
 * per language so the web and both native hosts read the same values and tuning is a data change. wakeLanguages.json
 * names the three files of each language (pt-BR: wakeConfig.json, wakeModel.json, commandGrammar.json, the first
 * language, whose names stay as they were; en: the same names with `.en`):
 *  - the wake config: the engine spellings of the wake word (pt-BR: the person says "lótis", the Vosk model only knows
 *    stand-ins such as "lotes"; en: she says "Lotties", the model knows "lottie" and "lot ease"), the garbage path for
 *    everything else, the yes/no words of the spoken confirmation, the starting threshold and the time and session
 *    limits, and how the command recogniser writes the wake word (`recognized`, read by the parser only, never a
 *    grammar word);
 *  - the model pin (vosk-model-small-pt-0.3, vosk-model-small-en-us-0.15, both Apache-2.0): its upstream URL, the size
 *    and MD5 the publisher lists, and the SHA-256 Lotties pins (null until the first wake-model-check run printed it).
 *    The web image serves a file only when pinned (scripts/fetch-wake-model.mjs, WAKE_MODEL=true), at wakeModelPath().
 *
 * Every grammar word must be in the model's vocabulary: Vosk silently drops a missing word from a grammar, so
 * .github/workflows/wake-model-check.yml fails on any miss (same word rule as wakeGrammarWords) and the native hosts
 * must refuse to listen when one is missing. Nothing here is user data. Keep this module free of DOM or Node APIs.
 */
import configEn from './wakeConfig.en.json';
import config from './wakeConfig.json';
import languageFiles from './wakeLanguages.json';
import modelEn from './wakeModel.en.json';
import model from './wakeModel.json';

/** The languages of the wake word mode: the parser's (voice/numberWords.ts `SpeechLocale`). */
export type WakeLanguage = 'pt-BR' | 'en';

export const WAKE_LANGUAGES: readonly WakeLanguage[] = ['pt-BR', 'en'];

export function isWakeLanguage(value: unknown): value is WakeLanguage {
  return WAKE_LANGUAGES.some((language) => language === value);
}

export interface WakeConfig {
  version: number;
  language: string;
  /** Name of the model in wakeModel.json the spellings were checked against. */
  model: string;
  /** What the person says; never a grammar word (it is not in the model's vocabulary). */
  spokenWakeWord: string;
  wake: {
    /** Grammar phrases that count as the wake word (engine spellings, never shown to the person). */
    phrases: string[];
    /** Starting word confidence T1 for a wake. */
    confidenceMin: number;
    /** T1 rises by raiseBy while the energy gate was open more than gateOpenShare of the last windowMs. */
    adaptive: { raiseBy: number; gateOpenShare: number; windowMs: number };
    /** Command speech must start within this time after the wake word... */
    commandStartWindowMs: number;
    /** ...else, after this silence, a soft wake tone plays... */
    toneAfterSilenceMs: number;
    /** ...and the command may start within this time after the tone. */
    afterToneWindowMs: number;
  };
  /**
   * How the command recogniser (stage 2) writes the wake form at the start of what it heard: never grammar words
   * (they need not be in the model; "lótis" is not), read only by the parser (handsFree/wakeParser.ts), which strips
   * them, and an ask form before one ("peça ao lótis"), only at the start of the command. Tuned from the guided test
   * (design 51 section 6.3): a spelling no phone produces is dropped.
   */
  recognized: { spellings: string[]; askForms: string[] };
  /**
   * Everything that is not the wake word: `word` ("[unk]") when the model has it, and the distractor phrases: near
   * misses that must win over the wake phrases (en: "lottie", a person's name, and "lots of"; pt-BR: none). With
   * neither, the hosts refuse to listen (state "model problem"), never a grammar of wake phrases alone.
   */
  garbage: { word: string; distractors: string[] };
  /** Stage 3 grammar after a tier B question: a yes writes, anything else or silence within listenMs does not. */
  confirm: { yes: string[]; no: string[]; listenMs: number };
  audio: {
    sampleRateHz: number;
    ringBufferMs: number;
    gate: { openAboveNoiseDb: number; openForMs: number; preRollMs: number };
  };
  command: { maxMs: number; pageAnswerTimeoutMs: number };
  session: {
    defaultLimitHours: number;
    limitChoicesHours: number[];
    allowUntilStopped: boolean;
    pauseMinutes: number;
    stopBelowBatteryPercent: number;
  };
}

export interface WakeModel {
  name: string;
  /** Upstream download used by the image build and CI (an operator may point the build at a mirror). */
  url: string;
  bytes: number;
  /** As published by the model's author (checksumSource). */
  md5: string;
  /** Pinned by Lotties from the first wake-model-check run; null = not pinned, so never served. */
  sha256: string | null;
  license: string;
  licenseSource: string;
  checksumSource: string;
}

/** The files of one language (wakeLanguages.json), relative to this folder: what CI, the image build and Gradle read. */
export interface WakeLanguageFiles {
  config: string;
  model: string;
  commandGrammar: string;
}

export const WAKE_LANGUAGE_FILES: Readonly<Record<WakeLanguage, WakeLanguageFiles>> = languageFiles;

/** The wake config of each language. */
export const WAKE_CONFIGS: Readonly<Record<WakeLanguage, WakeConfig>> = {
  'pt-BR': config,
  en: configEn,
};

/** The model pin of each language. */
export const WAKE_MODELS: Readonly<Record<WakeLanguage, WakeModel>> = {
  'pt-BR': model,
  en: modelEn as WakeModel,
};

/** The pt-BR data (the first language; every caller before English read these). */
export const WAKE_CONFIG: WakeConfig = WAKE_CONFIGS['pt-BR'];
export const WAKE_MODEL: WakeModel = WAKE_MODELS['pt-BR'];

/** Published folder of the model, relative to the app's base URL (served by nginx, never in the Vite output). */
export const WAKE_MODEL_DIR = 'models/wake';

/**
 * Where the web image serves the model: the name plus the first 12 hex digits of its SHA-256, so the path changes
 * with the content and can be cached as immutable. Null while the model is not pinned. scripts/fetch-wake-model.mjs
 * names the file by the same rule (a test checks).
 */
export function wakeModelPath(pin: Pick<WakeModel, 'name' | 'sha256'> = WAKE_MODEL): string | null {
  if (!pin.sha256) return null;
  return `${WAKE_MODEL_DIR}/${pin.name}-${pin.sha256.slice(0, 12)}.zip`;
}

/** `wakeModelPath` of a language's pin: each language has its own file (null while it is not pinned). */
export function wakeModelPathFor(language: WakeLanguage): string | null {
  return wakeModelPath(WAKE_MODELS[language]);
}

const words = (phrase: string) => phrase.split(' ').filter(Boolean);

/**
 * Every word a grammar of the engine uses, once, in first-seen order: the wake phrases, the garbage word and its
 * distractors, the yes and no words. The CI vocabulary check (code/web/scripts/wake-model-check.py) applies the same
 * rule to the same file.
 */
export function wakeGrammarWords(c: WakeConfig = WAKE_CONFIG): string[] {
  const all = [
    ...c.wake.phrases.flatMap(words),
    c.garbage.word,
    ...c.garbage.distractors.flatMap(words),
    ...c.confirm.yes.flatMap(words),
    ...c.confirm.no.flatMap(words),
  ];
  return [...new Set(all)];
}

/**
 * A lower-case phrase of single-space-separated words, in NFC (the form of the model's word list): pt-BR words with
 * accents; English words of ASCII letters with at most one inner apostrophe ("lottie's", as the English model writes
 * possessives and contractions).
 */
const PHRASES: Readonly<Record<WakeLanguage, RegExp>> = {
  'pt-BR': /^[a-zà-ÿ]+( [a-zà-ÿ]+)*$/u,
  en: /^[a-z]+(?:'[a-z]+)?( [a-z]+(?:'[a-z]+)?)*$/,
};

/** The phrase rule of `language` (pt-BR's for a language that is not one: the data is refused anyway). */
export function wakePhrasePattern(language: string): RegExp {
  return isWakeLanguage(language) ? PHRASES[language] : PHRASES['pt-BR'];
}

const HEX = (length: number) => new RegExp(`^[0-9a-f]{${length}}$`);

/** The pin of the language a config names, or the pt-BR pin (the default of `wakeConfigProblems`). */
const pinOf = (c: WakeConfig): WakeModel =>
  isWakeLanguage(c.language) ? WAKE_MODELS[c.language] : WAKE_MODEL;

const positiveInt = (value: number) => Number.isInteger(value) && value > 0;
const share = (value: number) => Number.isFinite(value) && value > 0 && value < 1;

/** What is wrong with the wake data, as messages; empty when it is usable. */
export function wakeConfigProblems(c: WakeConfig = WAKE_CONFIG, m: WakeModel = pinOf(c)): string[] {
  const problems: string[] = [];
  const fail = (message: string) => problems.push(message);
  const phrase = wakePhrasePattern(c.language);
  const phraseList = (label: string, list: string[], required: boolean) => {
    if (required && list.length === 0) fail(`${label} is empty`);
    if (new Set(list).size !== list.length) fail(`${label} has a duplicate`);
    for (const item of list) {
      if (item !== item.normalize('NFC') || !phrase.test(item)) {
        fail(`${label}: "${item}" is not lower-case words separated by single spaces (NFC)`);
      }
    }
  };

  if (!positiveInt(c.version)) fail('version must be a positive integer');
  if (!isWakeLanguage(c.language)) {
    fail(`language must be one of ${WAKE_LANGUAGES.join(', ')} (design 51 section 15)`);
  }
  if (c.model !== m.name) fail(`model "${c.model}" is not the pinned model "${m.name}"`);

  phraseList('wake.phrases', c.wake.phrases, true);
  phraseList('garbage.distractors', c.garbage.distractors, false);
  phraseList('confirm.yes', c.confirm.yes, true);
  phraseList('confirm.no', c.confirm.no, true);
  const spoken = c.spokenWakeWord.normalize('NFC');
  if (c.wake.phrases.some((phrase) => words(phrase).includes(spoken))) {
    fail(
      `wake.phrases must not use "${spoken}": it is not in the model's vocabulary (design 51 section 2.3)`,
    );
  }
  phraseList('recognized.spellings', c.recognized.spellings, true);
  phraseList('recognized.askForms', c.recognized.askForms, false);
  for (const spelling of c.recognized.spellings) {
    if (words(spelling).length !== 1) fail(`recognized.spellings: "${spelling}" is not one word`);
  }
  if (!c.recognized.spellings.includes(spoken)) {
    fail(`recognized.spellings must hold "${spoken}" (what the person says)`);
  }
  if (c.garbage.word !== '[unk]') fail('garbage.word must be [unk]');
  const wakeSet = new Set(c.wake.phrases);
  for (const phrase of c.garbage.distractors) {
    if (wakeSet.has(phrase)) fail(`garbage.distractors: "${phrase}" is also a wake phrase`);
  }
  const yes = new Set(c.confirm.yes);
  for (const phrase of c.confirm.no) {
    if (yes.has(phrase)) fail(`confirm: "${phrase}" is both yes and no`);
  }
  for (const phrase of [...c.confirm.yes, ...c.confirm.no]) {
    if (wakeSet.has(phrase)) fail(`confirm: "${phrase}" is also a wake phrase`);
  }

  const { wake } = c;
  if (!(wake.confidenceMin > 0 && wake.confidenceMin <= 1))
    fail('wake.confidenceMin must be in (0, 1]');
  if (!(wake.adaptive.raiseBy > 0 && wake.confidenceMin + wake.adaptive.raiseBy <= 1)) {
    fail('wake.adaptive.raiseBy must be positive and keep the threshold at most 1');
  }
  if (!share(wake.adaptive.gateOpenShare)) fail('wake.adaptive.gateOpenShare must be in (0, 1)');
  for (const [label, value] of [
    ['wake.adaptive.windowMs', wake.adaptive.windowMs],
    ['wake.commandStartWindowMs', wake.commandStartWindowMs],
    ['wake.toneAfterSilenceMs', wake.toneAfterSilenceMs],
    ['wake.afterToneWindowMs', wake.afterToneWindowMs],
    ['confirm.listenMs', c.confirm.listenMs],
    ['audio.sampleRateHz', c.audio.sampleRateHz],
    ['audio.ringBufferMs', c.audio.ringBufferMs],
    ['audio.gate.openForMs', c.audio.gate.openForMs],
    ['audio.gate.preRollMs', c.audio.gate.preRollMs],
    ['command.maxMs', c.command.maxMs],
    ['command.pageAnswerTimeoutMs', c.command.pageAnswerTimeoutMs],
    ['session.defaultLimitHours', c.session.defaultLimitHours],
    ['session.pauseMinutes', c.session.pauseMinutes],
  ] as const) {
    if (!positiveInt(value)) fail(`${label} must be a positive integer`);
  }
  if (wake.toneAfterSilenceMs >= wake.commandStartWindowMs) {
    fail('wake.toneAfterSilenceMs must be shorter than wake.commandStartWindowMs');
  }
  if (c.audio.sampleRateHz !== 16000)
    fail('audio.sampleRateHz must be 16000 (the model is 16 kHz)');
  if (c.audio.gate.preRollMs >= c.audio.ringBufferMs) {
    fail('audio.gate.preRollMs must fit in audio.ringBufferMs');
  }
  if (!(c.audio.gate.openAboveNoiseDb > 0)) fail('audio.gate.openAboveNoiseDb must be positive');
  const choices = c.session.limitChoicesHours;
  if (choices.length === 0 || !choices.every(positiveInt)) {
    fail('session.limitChoicesHours must be positive integers');
  }
  if (!choices.every((value, i) => i === 0 || value > choices[i - 1])) {
    fail('session.limitChoicesHours must be increasing');
  }
  if (!choices.includes(c.session.defaultLimitHours)) {
    fail('session.defaultLimitHours must be one of session.limitChoicesHours');
  }
  const battery = c.session.stopBelowBatteryPercent;
  if (!(Number.isInteger(battery) && battery > 0 && battery < 100)) {
    fail('session.stopBelowBatteryPercent must be an integer in (0, 100)');
  }

  if (!/^https:\/\//.test(m.url)) fail('model url must be https');
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(m.name)) fail('model name must be a plain file name');
  if (!positiveInt(m.bytes)) fail('model bytes must be a positive integer');
  if (!HEX(32).test(m.md5)) fail('model md5 must be 32 lower-case hex digits');
  if (m.sha256 !== null && !HEX(64).test(m.sha256))
    fail('model sha256 must be null or 64 lower-case hex digits');
  if (m.license !== 'Apache-2.0') fail('model license must be Apache-2.0 (design 51 section 2.2)');
  return problems;
}
