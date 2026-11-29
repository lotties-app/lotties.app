import { WAKE_CONFIG, WAKE_MODEL, type WakeConfig } from './wakeConfig';

/*
 * The stage 2 grammar of the Vosk fallback (docs/design/51-wake-word.md sections 2.4, 2.5 and 5): the phrases the
 * command recogniser is biased towards when the phone's own recogniser cannot take our audio (Android 12 or older, no
 * on-device language) and on iOS while locked. Vosk compiles the phrases into a bigram language model, so they bias
 * rather than force; whatever it hears still goes through the parser (handsFree/wakeParser.ts), which decides.
 *
 * Contract (the Android service reads it as `WakeStartOptions.commandGrammar`, design 51 section 3.6): a JSON object
 * `{ version, model, language: "pt-BR", phrases }`; `model` is wakeModel.json `name`; every phrase is lower-case words
 * separated by single spaces, NFC (as the model's word list writes them, accents included), plus `[unk]` (required, the
 * last phrase); 1 to 20,000 phrases, no duplicate. `version` changes whenever the phrases change. Native checks every
 * word with `vosk_model_find_word` and refuses to listen on a miss; CI checks the same words against the real model
 * (code/web/scripts/wake-model-check.py reads commandGrammar.json, which commandGrammar.test.ts keeps equal to
 * `commandGrammar()`). Step 1 commands only (design 51 section 5); T8 adds steps 2 and 3. Every phrase parses to a
 * command, a session control or "say the amount" (the test), so the grammar never drifts from the lexicon.
 */

export const COMMAND_GRAMMAR_VERSION = 1;
export const COMMAND_GRAMMAR_MAX_PHRASES = 20_000;
export const UNK = '[unk]';

/** The same shape as `WakeCommandGrammar` of the native contract (platform/wakeWordTypes.ts on the Android branch). */
export interface WakeCommandGrammar {
  version: number;
  model: string;
  language: 'pt-BR';
  phrases: string[];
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
  'lado esquerdo',
  'lado direito',
  'esquerdo',
  'direito',
  'começou no peito esquerdo',
  'começou no peito direito',
  'começou a mamar',
  'parou de mamar',
  'terminou de mamar',
  'terminou a mamada',
  'acabou de mamar',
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
  'começou a soneca',
  'acordou',
  'ela acordou',
  'ele acordou',
  'acabou de acordar',
  'terminou a soneca',
  'despertou',
];

const BARE_STOP = ['parou', 'terminou', 'acabou'];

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

const QUESTIONS = ['quando foi a última mamada', 'quanto leite hoje', 'quanto ela tomou hoje'];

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

/** Every phrase of the grammar, deduplicated, `[unk]` last. */
export function commandGrammarPhrases(config: Pick<WakeConfig, 'wake'> = WAKE_CONFIG): string[] {
  const phrases = [
    // A trace of the wake word heard again at the start is recognised as such (the parser strips it).
    ...config.wake.phrases,
    ...bottlePhrases(),
    ...NURSING,
    ...SLEEP,
    ...BARE_STOP,
    ...DIAPER,
    ...QUESTIONS,
    ...UNDO,
    ...PAUSE_RESUME,
    ...SESSION,
    ...REQUESTS,
    ...AFTER_ASK,
  ].map((phrase) => phrase.normalize('NFC'));
  return [...new Set(phrases), UNK];
}

/** The grammar the page hands native (`WakeStartOptions.commandGrammar`). */
export function commandGrammar(): WakeCommandGrammar {
  return {
    version: COMMAND_GRAMMAR_VERSION,
    model: WAKE_MODEL.name,
    language: 'pt-BR',
    phrases: commandGrammarPhrases(),
  };
}

const PHRASE = /^[a-zà-ÿ]+( [a-zà-ÿ]+)*$/u;

/** What is wrong with a grammar, as messages (the checks the Android service makes, WakeData.kt `CommandGrammar`). */
export function commandGrammarProblems(
  grammar: WakeCommandGrammar,
  modelName: string = WAKE_MODEL.name,
): string[] {
  const problems: string[] = [];
  if (!(Number.isInteger(grammar.version) && grammar.version > 0)) {
    problems.push('version must be a positive integer');
  }
  if (grammar.model !== modelName)
    problems.push(`model "${grammar.model}" is not the pinned model`);
  if (grammar.language !== 'pt-BR') problems.push('language must be pt-BR');
  const { phrases } = grammar;
  if (phrases.length === 0 || phrases.length > COMMAND_GRAMMAR_MAX_PHRASES) {
    problems.push(`phrases must hold 1 to ${COMMAND_GRAMMAR_MAX_PHRASES} phrases`);
  }
  if (!phrases.includes(UNK)) problems.push(`phrases must include ${UNK}`);
  if (new Set(phrases).size !== phrases.length) problems.push('phrases has a duplicate');
  for (const phrase of phrases) {
    if (phrase === UNK) continue;
    if (phrase !== phrase.normalize('NFC') || !PHRASE.test(phrase)) {
      problems.push(`"${phrase}" is not lower-case words separated by single spaces (NFC)`);
    }
  }
  return problems;
}

/** Every word of the grammar once, in first-seen order: the words the CI vocabulary check looks up. */
export function commandGrammarWords(grammar: WakeCommandGrammar = commandGrammar()): string[] {
  return [...new Set(grammar.phrases.flatMap((phrase) => phrase.split(' ').filter(Boolean)))];
}
