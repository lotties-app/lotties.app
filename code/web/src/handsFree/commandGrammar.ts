import {
  isWakeLanguage,
  WAKE_CONFIG,
  WAKE_CONFIGS,
  WAKE_LANGUAGES,
  WAKE_MODEL,
  WAKE_MODELS,
  wakePhrasePattern,
  type WakeConfig,
  type WakeLanguage,
} from './wakeConfig';
import { WAKE_MEDICATION_GRAMMAR } from './wakeMedication';

/*
 * The stage 2 grammar of the Vosk fallback (docs/design/51-wake-word.md sections 2.4, 2.5, 5 and 16): the phrases the
 * command recogniser is biased towards when the phone's own recogniser cannot take our audio (Android 12 or older, no
 * on-device language) and on iOS while locked. Vosk compiles the phrases into a bigram language model, so they bias
 * rather than force; whatever it hears still goes through the parser (handsFree/wakeParser.ts), which decides.
 *
 * Contract (the Android service reads it as `WakeStartOptions.commandGrammar`, design 51 sections 3.6 and 16): a JSON
 * object `{ version, model, language, phrases }`, one per language (pt-BR: commandGrammar.json, en:
 * commandGrammar.en.json); `model` is the `name` of that language's pin; `language` is the wake language ("pt-BR",
 * "en"); every phrase is lower-case words separated by single spaces, NFC (as the model's word list writes them:
 * accents in pt-BR, an inner apostrophe in English), plus `[unk]` (required, the last phrase); 1 to 20,000 phrases, no
 * duplicate. `version` changes whenever the phrases of that language change. Native checks every word with
 * `vosk_model_find_word` and refuses to listen on a miss; CI checks the same words against the real model
 * (code/web/scripts/wake-model-check.py reads the committed files, which the commandGrammar tests keep equal to
 * `commandGrammar(language)`). Step 1 commands only (design 51 section 5); T8 adds steps 2 and 3. Every phrase parses
 * to a command, a session control or "say the amount" (the tests), so the grammar never drifts from the lexicon.
 * pt-BR version 2 (fix round 1): no bare stop ("parou") and no side alone ("lado esquerdo"): the strict parser refuses
 * both. English version 1: the same commands in English, words the English model has (design 51 section 16).
 * T10 (design 51 section 17, D2): pt-BR version 3 adds "acaba de dormir", "ela acaba de dormir", "acaba de acordar",
 * "acaba de mamar"; English version 2 adds "just fell asleep", "she just fell asleep", "just woke up", "she just woke
 * up". Each is worded as a statement, so it always asks first (tier B `may_be_question`), whatever the policy.
 * Design 51 section 18: pt-BR version 4 and English version 3 add the last-diaper and last-sleep questions, built only
 * from words the previous versions had (a test pins it), so no new word can be missing from a model.
 * Design 51 section 18.7: pt-BR version 5 and English version 4 add the two medicine sentences of wakeMedication.ts
 * (`WAKE_MEDICATION_GRAMMAR`). They bring new words (a test lists them); native refuses to listen in that language if
 * one is missing from its model, and the CI vocabulary check reads the committed files.
 */

/** The pt-BR grammar's version. */
export const COMMAND_GRAMMAR_VERSION = 5;
export const COMMAND_GRAMMAR_VERSIONS: Readonly<Record<WakeLanguage, number>> = {
  'pt-BR': COMMAND_GRAMMAR_VERSION,
  en: 4,
};
export const COMMAND_GRAMMAR_MAX_PHRASES = 20_000;
export const UNK = '[unk]';

/**
 * The voice phrases a phone kept (docs/design/53-voice-synonym-catalog.md section 5.2), expanded for the grammar: each
 * kept entry's phrase, an `{amount}` phrase once per spoken amount (`spokenAmounts`). Same phrase rule as `phrases`,
 * none of them in `phrases`, no `[unk]`, no duplicate; `phrases` plus these at most `COMMAND_GRAMMAR_MAX_PHRASES`.
 * Native checks the base `phrases` exactly as before (a missing word fails closed) and drops each extra phrase with a
 * word its model lacks instead (counted in the status as `extraDropped`), then compiles base plus kept extras.
 */
export interface WakeCommandGrammarExtra {
  /** The voice phrases document's version the phrases come from (a positive integer). */
  phrasesVersion: number;
  phrases: string[];
}

/** The same shape as `WakeCommandGrammar` of the native contract (platform/wakeWordTypes.ts on the Android branch). */
export interface WakeCommandGrammar {
  version: number;
  model: string;
  language: WakeLanguage;
  phrases: string[];
  /** The voice phrases' extra phrases; absent when the phone kept none (the grammar is then the committed one). */
  extra?: WakeCommandGrammarExtra;
}

const UNITS = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
const TEENS = [
  'dez',
  'onze',
  'doze',
  'treze',
  'quatorze',
  'quinze',
  'dezesseis',
  'dezessete',
  'dezoito',
  'dezenove',
];
const TENS = [
  '',
  '',
  'vinte',
  'trinta',
  'quarenta',
  'cinquenta',
  'sessenta',
  'setenta',
  'oitenta',
  'noventa',
];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos'];

/** 1-599 in pt-BR words, masculine ("cento e vinte e cinco"), as the parser reads them (voice/numberWords.ts). */
export function spellPtNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 599) throw new RangeError(`not spelled: ${n}`);
  if (n === 100) return 'cem';
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) parts.push(HUNDREDS[hundreds]);
  if (rest >= 20) {
    parts.push(TENS[Math.floor(rest / 10)]);
    if (rest % 10 > 0) parts.push(UNITS[rest % 10]);
  } else if (rest >= 10) parts.push(TEENS[rest - 10]);
  else if (rest > 0) parts.push(UNITS[rest]);
  return parts.join(' e ');
}

/** Ounces are feminine: "uma onça", "duas onças". */
const ounces = (n: number) =>
  n === 1 ? 'uma onça' : `${n === 2 ? 'duas' : spellPtNumber(n)} onças`;

const range = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

const BOTTLE_MAX = 500;

function bottlePhrases(): string[] {
  const every = range(1, BOTTLE_MAX).map(spellPtNumber);
  const round = range(10, 300, 10).map(spellPtNumber);
  return [
    'uma mamadeira',
    'mamadeira de fórmula',
    'mamadeira de leite materno',
    ...every.map((n) => `mamadeira de ${n}`),
    ...every.map((n) => `mamadeira de ${n} ml`),
    ...every.map((n) => `mamadeira de ${n} mililitros`),
    ...round.map((n) => `uma mamadeira de ${n} de fórmula`),
    ...round.map((n) => `mamadeira de ${n} de leite materno`),
    ...range(1, 16).map((n) => `mamadeira de ${ounces(n)}`),
    'mamadeira de cento e vinte de leite',
  ];
}

const NURSING = [
  'peito esquerdo',
  'peito direito',
  'começou no peito esquerdo',
  'começou no peito direito',
  'começou a mamar',
  'parou de mamar',
  'terminou de mamar',
  'terminou a mamada',
  'acabou de mamar',
  'acaba de mamar',
  'largou o peito',
];

const SLEEP = [
  'dormiu',
  'ela dormiu',
  'ele dormiu',
  'adormeceu',
  'pegou no sono',
  'caiu no sono',
  'acabou de dormir',
  'acaba de dormir',
  'ela acaba de dormir',
  'começou a soneca',
  'acordou',
  'ela acordou',
  'ele acordou',
  'acabou de acordar',
  'acaba de acordar',
  'terminou a soneca',
  'despertou',
];

const DIAPER = [
  'fralda de xixi',
  'fralda de cocô',
  'fralda de xixi e cocô',
  'fralda molhada',
  'fralda suja',
  'fez xixi',
  'fez cocô',
  'fez xixi e cocô',
  'troquei a fralda de xixi',
  'troquei a fralda de cocô',
];

const QUESTIONS = [
  'quando foi a última mamada',
  'quanto leite hoje',
  'quanto ela tomou hoje',
  // Version 4 (design 51 section 18): the last diaper and the last sleep, only with words version 3 already had.
  'quando foi a última fralda',
  'quando foi a última fralda de xixi',
  'quando foi a última fralda de cocô',
  'quando ela dormiu',
  'quando ela acordou',
];

const UNDO = ['desfazer', 'desfazer isso', 'desfaz', 'desfazer o último registro'];

const TIMERS = ['a mamada', 'a mamadeira', 'o sono', 'a soneca'];
const PAUSE_RESUME = ['pausar', 'pausa', 'retomar', 'retoma'].flatMap((verb) => [
  verb,
  ...TIMERS.map((timer) => `${verb} ${timer}`),
]);

const SESSION = ['pare de ouvir', 'pare de escutar', 'pausa a escuta'];

const REQUESTS = ['marque', 'marca', 'anote', 'anota', 'registre', 'registra'].flatMap((verb) => [
  `${verb} uma mamadeira de cento e vinte`,
  `${verb} fralda de xixi`,
  `${verb} que ela dormiu`,
  `${verb} que ela acordou`,
]);

/** What follows "peça ao lotes" when stage 2 starts right after the wake phrase. */
const AFTER_ASK = [
  'para marcar uma mamadeira de noventa',
  'para anotar que ela dormiu',
  'para registrar fralda de cocô',
  'pra marcar fralda de xixi',
];

/* ---- English (design 51 section 16) ---- */

const EN_UNITS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const EN_TEENS = [
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const EN_TENS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
];

/** 1-999 in English words, US style without "and" ("one hundred twenty five"), as the parser reads them. */
export function spellEnNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new RangeError(`not spelled: ${n}`);
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) parts.push(EN_UNITS[hundreds], 'hundred');
  if (rest >= 20) {
    parts.push(EN_TENS[Math.floor(rest / 10)]);
    if (rest % 10 > 0) parts.push(EN_UNITS[rest % 10]);
  } else if (rest >= 10) parts.push(EN_TEENS[rest - 10]);
  else if (rest > 0) parts.push(EN_UNITS[rest]);
  return parts.join(' ');
}

const enOunces = (n: number) => `${spellEnNumber(n)} ${n === 1 ? 'ounce' : 'ounces'}`;

function enBottlePhrases(): string[] {
  const every = range(1, BOTTLE_MAX).map(spellEnNumber);
  const round = range(10, 300, 10).map(spellEnNumber);
  const ounces = range(1, 16);
  return [
    'a bottle',
    'bottle of formula',
    'bottle of breast milk',
    ...every.map((n) => `bottle of ${n}`),
    ...every.map((n) => `bottle of ${n} ml`),
    ...every.map((n) => `bottle of ${n} milliliters`),
    ...round.map((n) => `a ${n} milliliter bottle`),
    ...round.map((n) => `bottle of ${n} milliliters of formula`),
    ...round.map((n) => `bottle of ${n} milliliters of breast milk`),
    ...ounces.map((n) => `bottle of ${enOunces(n)}`),
    ...ounces.map((n) => `a ${spellEnNumber(n)} ounce bottle`),
    // From two: "one and a half" is not read as a number ("one" is an article there).
    ...range(2, 10).map((n) => `bottle of ${spellEnNumber(n)} and a half ounces`),
    'bottle of one hundred and twenty',
  ];
}

const EN_NURSING = [
  'left breast',
  'right breast',
  'started nursing on the left',
  'started nursing on the right',
  'start nursing',
  'started breastfeeding',
  'stop nursing',
  'stopped nursing',
  'finished nursing',
];

const EN_SLEEP = [
  'fell asleep',
  'she fell asleep',
  'he fell asleep',
  'just fell asleep',
  'she just fell asleep',
  'went to sleep',
  'she went to sleep',
  'dozed off',
  'nodded off',
  'woke up',
  'she woke up',
  'he woke up',
  'just woke up',
  'she just woke up',
];

const EN_DIAPER = [
  'wet diaper',
  'dirty diaper',
  'wet and dirty diaper',
  'poopy diaper',
  'mixed diaper',
  'she peed',
  'she pooped',
  'he peed',
  'he pooped',
  'changed a wet diaper',
  'changed a dirty diaper',
  'wet nappy',
  'dirty nappy',
];

const EN_QUESTIONS = [
  'when was the last feed',
  'how much milk today',
  'how much did she drink today',
  // Version 3 (design 51 section 18): the last diaper and the last sleep, only with words version 2 already had.
  'when was the last diaper',
  'when was the last wet diaper',
  'when was the last dirty diaper',
  'when was the last nap',
  'when was the last sleep',
];

const EN_UNDO = ['undo', 'undo that', 'undo the last entry', 'cancel that', 'scratch that'];

const EN_TIMERS = ['the nursing', 'the feed', 'the bottle', 'the sleep', 'the nap'];
const EN_PAUSE_RESUME = ['pause', 'resume'].flatMap((verb) => [
  verb,
  ...EN_TIMERS.map((timer) => `${verb} ${timer}`),
]);

const EN_SESSION = ['stop listening', 'pause listening'];

const EN_REQUESTS = [
  ...['log', 'add', 'record', 'note', 'mark'].flatMap((verb) => [
    `${verb} a bottle of one hundred twenty`,
    `${verb} a wet diaper`,
    `${verb} that she fell asleep`,
    `${verb} that she woke up`,
  ]),
  'please log a wet diaper',
  'can you log a dirty diaper',
  'could you log a bottle of ninety',
];

/** What follows "ask lottie's" when stage 2 starts right after the wake phrase. */
const EN_AFTER_ASK = [
  'to log a bottle of ninety',
  'to note that she fell asleep',
  'to log a dirty diaper',
  'to record a wet diaper',
];

/** The command phrases of a language, without the wake phrases and `[unk]`. */
const COMMANDS: Readonly<Record<WakeLanguage, () => string[]>> = {
  'pt-BR': () => [
    ...bottlePhrases(),
    ...NURSING,
    ...SLEEP,
    ...DIAPER,
    ...QUESTIONS,
    ...UNDO,
    ...PAUSE_RESUME,
    ...SESSION,
    ...REQUESTS,
    ...AFTER_ASK,
    ...WAKE_MEDICATION_GRAMMAR['pt-BR'],
  ],
  en: () => [
    ...enBottlePhrases(),
    ...EN_NURSING,
    ...EN_SLEEP,
    ...EN_DIAPER,
    ...EN_QUESTIONS,
    ...EN_UNDO,
    ...EN_PAUSE_RESUME,
    ...EN_SESSION,
    ...EN_REQUESTS,
    ...EN_AFTER_ASK,
    ...WAKE_MEDICATION_GRAMMAR.en,
  ],
};

/**
 * What an `{amount}` slot of a voice phrase stands for in the grammar (docs/design/53 section 2.4), as the built-in
 * bottle phrases spell amounts: with no unit fixed by the phrase, every amount 1-500 bare, with "ml" and with the
 * spelled millilitre word, and 1-16 ounces; after a fixed millilitre unit the bare amounts 1-500; after a fixed ounce
 * unit the amounts 1-16 (pt-BR feminine, "uma", "duas"); after a litre unit none (no whole litre is a bottle).
 */
export function spokenAmounts(language: WakeLanguage, unit: 'ml' | 'oz' | 'l' | null): string[] {
  const en = language === 'en';
  const spell = en ? spellEnNumber : spellPtNumber;
  const every = range(1, BOTTLE_MAX).map(spell);
  const fewOunces = range(1, 16);
  if (unit === 'l') return [];
  if (unit === 'ml') return every;
  if (unit === 'oz') {
    return fewOunces.map((n) =>
      en ? spellEnNumber(n) : n === 1 ? 'uma' : n === 2 ? 'duas' : spellPtNumber(n),
    );
  }
  const millilitres = en ? 'milliliters' : 'mililitros';
  return [
    ...every,
    ...every.map((n) => `${n} ml`),
    ...every.map((n) => `${n} ${millilitres}`),
    ...fewOunces.map((n) => (en ? enOunces(n) : ounces(n))),
  ];
}

const languageOf = (config: Partial<Pick<WakeConfig, 'language'>>): WakeLanguage =>
  isWakeLanguage(config.language) ? config.language : 'pt-BR';

/** Every phrase of the grammar of `config`'s language (pt-BR by default), deduplicated, `[unk]` last. */
export function commandGrammarPhrases(
  config: Pick<WakeConfig, 'wake'> & Partial<Pick<WakeConfig, 'language'>> = WAKE_CONFIG,
): string[] {
  const phrases = [
    // A trace of the wake word heard again at the start is recognised as such (the parser strips it).
    ...config.wake.phrases,
    ...COMMANDS[languageOf(config)](),
  ].map((phrase) => phrase.normalize('NFC'));
  return [...new Set(phrases), UNK];
}

/** The grammar the page hands native for a wake language (`WakeStartOptions.commandGrammar`); pt-BR by default. */
export function commandGrammar(language: WakeLanguage = 'pt-BR'): WakeCommandGrammar {
  return {
    version: COMMAND_GRAMMAR_VERSIONS[language],
    model: WAKE_MODELS[language].name,
    language,
    phrases: commandGrammarPhrases(WAKE_CONFIGS[language]),
  };
}

/** The pin a grammar must name: its language's (pt-BR's when the language is not one). */
const modelNameOf = (grammar: WakeCommandGrammar) =>
  isWakeLanguage(grammar.language) ? WAKE_MODELS[grammar.language].name : WAKE_MODEL.name;

/** What is wrong with a grammar, as messages (the checks the Android service makes, WakeData.kt `CommandGrammar`). */
export function commandGrammarProblems(
  grammar: WakeCommandGrammar,
  modelName: string = modelNameOf(grammar),
): string[] {
  const problems: string[] = [];
  if (!(Number.isInteger(grammar.version) && grammar.version > 0)) {
    problems.push('version must be a positive integer');
  }
  if (grammar.model !== modelName)
    problems.push(`model "${grammar.model}" is not the pinned model`);
  if (!isWakeLanguage(grammar.language)) {
    problems.push(`language must be one of ${WAKE_LANGUAGES.join(', ')}`);
  }
  const { phrases } = grammar;
  if (phrases.length === 0 || phrases.length > COMMAND_GRAMMAR_MAX_PHRASES) {
    problems.push(`phrases must hold 1 to ${COMMAND_GRAMMAR_MAX_PHRASES} phrases`);
  }
  if (!phrases.includes(UNK)) problems.push(`phrases must include ${UNK}`);
  if (new Set(phrases).size !== phrases.length) problems.push('phrases has a duplicate');
  const phrase = wakePhrasePattern(grammar.language);
  for (const item of phrases) {
    if (item === UNK) continue;
    if (item !== item.normalize('NFC') || !phrase.test(item)) {
      problems.push(`"${item}" is not lower-case words separated by single spaces (NFC)`);
    }
  }
  if (grammar.extra !== undefined) problems.push(...extraProblems(grammar, phrase));
  return problems;
}

/** What is wrong with a grammar's voice phrases (`extra`), as messages. */
function extraProblems(grammar: WakeCommandGrammar, phrase: RegExp): string[] {
  const extra = grammar.extra;
  if (extra === undefined) return [];
  const problems: string[] = [];
  if (!(Number.isInteger(extra.phrasesVersion) && extra.phrasesVersion > 0)) {
    problems.push('extra.phrasesVersion must be a positive integer');
  }
  if (extra.phrases.length === 0) problems.push('extra.phrases is empty');
  if (grammar.phrases.length + extra.phrases.length > COMMAND_GRAMMAR_MAX_PHRASES) {
    problems.push(
      `phrases and extra.phrases hold more than ${COMMAND_GRAMMAR_MAX_PHRASES} phrases`,
    );
  }
  if (new Set(extra.phrases).size !== extra.phrases.length)
    problems.push('extra.phrases has a duplicate');
  const base = new Set(grammar.phrases);
  for (const item of extra.phrases) {
    if (base.has(item)) problems.push(`extra phrase "${item}" is already in phrases`);
    else if (item !== item.normalize('NFC') || !phrase.test(item)) {
      problems.push(
        `extra phrase "${item}" is not lower-case words separated by single spaces (NFC)`,
      );
    }
  }
  return problems;
}

/** Every word of the grammar once, in first-seen order: the words the CI vocabulary check looks up. */
export function commandGrammarWords(grammar: WakeCommandGrammar = commandGrammar()): string[] {
  return [...new Set(grammar.phrases.flatMap((phrase) => phrase.split(' ').filter(Boolean)))];
}
