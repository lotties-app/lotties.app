import type { SpeechLocale } from '../voice/numberWords';
import { strictWords } from '../voice/strictLexicon';
import { normalizeText } from '../voice/tokens';
import { WAKE_CONFIGS, type WakeConfig } from './wakeConfig';

/*
 * The words the wake word mode adds on top of the strict parser (docs/design/51-wake-word.md sections 4.1, 5.1 and
 * 15), after normalization (lower case, no accents, English contractions opened, as voice/tokens.ts writes them). Read
 * only by handsFree/wakeParser.ts.
 *
 * The wake form is stripped only at the start: an opener ("ok", "hey"), an ask form ("peça ao", "ask"), a spelling of
 * the wake word (the language's wake config `recognized`: "lótis", "Lotties", "Lottie's"...) or a wake phrase of
 * several words that no opener or ask form explains ("lot ease"), then, in English only, a polite form right before a
 * request verb ("can you", "please"), then a request verb ("marque", "anote", "para registrar", "log", "to note") and
 * "que" / "that". Only the imperative and the infinitive are requests; every other form is a report
 * (voice/strictLexicon.ts). The spellings are never command words: "lotes" or "Lottie" after the start makes the
 * sentence TV talk or talk about a person. The rest of the rules (states, the closed vocabulary, medicines, counts...)
 * are the strict parser's, shared with tap and speak (voice/tapParser.ts).
 */

type Seq = readonly string[];

export interface WakeLexicon {
  /** Normalized spellings of the wake word the command recogniser may write. */
  spellings: ReadonlySet<string>;
  /**
   * Wake phrases of several words that stand for the wake word on their own (en "lot ease"): the Vosk command grammar
   * starts with the wake phrases, so its result may too. pt-BR has none (its are an ask form and a spelling).
   */
  sequences: readonly Seq[];
  /** "ok", "ei", "hey": skipped only right before an ask form or a spelling ("ok lótis, dormiu"). */
  openers: ReadonlySet<string>;
  /** "peça ao", "ask": said right before a spelling. */
  askForms: readonly Seq[];
  /** English "can you", "could you": skipped only right before a request verb (pt-BR: none). */
  politeAsks: readonly Seq[];
  /** English "please": skipped only right before a request verb (pt-BR: none). */
  politeWords: ReadonlySet<string>;
  /** Request verbs, imperative or infinitive ("marque", "marcar"). */
  verbs: ReadonlySet<string>;
  /** Infinitives that may follow "para" / "to" ("peça ao lótis para marcar"). */
  infinitives: ReadonlySet<string>;
  /** "para", "pra", "to": only before an infinitive request verb (else "para" stays the stop verb). */
  linkers: ReadonlySet<string>;
  /** Said after a request verb: "anote que ela dormiu". */
  verbLinks: ReadonlySet<string>;
  /** "pare de ouvir" / "stop listening": the session ends (writes nothing). */
  stopListening: readonly Seq[];
  /** "pausa a escuta" / "pause listening": the session pauses (writes nothing). */
  pauseListening: readonly Seq[];
  /** The only other words a session command may hold. */
  sessionFillers: ReadonlySet<string>;
}

const set = (...words: string[]): ReadonlySet<string> => new Set(words);
const key = (word: string, locale: SpeechLocale) =>
  normalizeText(word, locale).replace(/[^a-z0-9]/g, '');
const seq = (phrase: string, locale: SpeechLocale): Seq =>
  phrase
    .split(' ')
    .map((word) => key(word, locale))
    .filter(Boolean);

function recognizedSpellings(config: WakeConfig, locale: SpeechLocale): ReadonlySet<string> {
  return new Set(config.recognized.spellings.map((spelling) => key(spelling, locale)));
}

type Base = Omit<WakeLexicon, 'sequences'>;

/**
 * The wake phrases of several words that the opener, ask form and spelling rules do not already strip ("lot ease";
 * not "hey lottie", "peça ao lotes"): stripped as a whole at the start.
 */
function wakeSequences(config: WakeConfig, locale: SpeechLocale, base: Base): Seq[] {
  const explained = (words: Seq) => {
    const last = words[words.length - 1] ?? '';
    if (!base.spellings.has(last)) return false;
    if (words.length === 2 && base.openers.has(words[0])) return true;
    return base.askForms.some(
      (form) => form.length === words.length - 1 && form.every((w, i) => words[i] === w),
    );
  };
  return config.wake.phrases
    .map((phrase) => seq(phrase, locale))
    .filter((words) => words.length > 1 && !explained(words));
}

function ptLexicon(config: WakeConfig): Base {
  const locale: SpeechLocale = 'pt-BR';
  return {
    spellings: recognizedSpellings(config, locale),
    openers: set('ok', 'okay', 'ei', 'oi', 'ola', 'e'),
    askForms: config.recognized.askForms.map((form) => seq(form, locale)),
    politeAsks: [],
    politeWords: set(),
    verbs: set(
      'marque',
      'marca',
      'marcar',
      'anote',
      'anota',
      'anotar',
      'registre',
      'registra',
      'registrar',
    ),
    infinitives: set('marcar', 'anotar', 'registrar'),
    linkers: set('para', 'pra'),
    verbLinks: set('que'),
    stopListening: [
      ['pare', 'de', 'ouvir'],
      ['pare', 'de', 'escutar'],
      ['para', 'de', 'ouvir'],
      ['para', 'de', 'escutar'],
      ['parar', 'de', 'ouvir'],
      ['parar', 'de', 'escutar'],
    ],
    pauseListening: [
      ['pausa', 'a', 'escuta'],
      ['pausar', 'a', 'escuta'],
      ['pause', 'a', 'escuta'],
    ],
    sessionFillers: set('por', 'favor', 'agora'),
  };
}

function enLexicon(config: WakeConfig): Base {
  const locale: SpeechLocale = 'en';
  return {
    spellings: recognizedSpellings(config, locale),
    openers: set('ok', 'okay', 'hey', 'hi'),
    askForms: config.recognized.askForms.map((form) => seq(form, locale)),
    politeAsks: [
      ['can', 'you'],
      ['could', 'you'],
      ['would', 'you'],
      ['will', 'you'],
    ],
    politeWords: set('please'),
    verbs: set('log', 'add', 'record', 'note', 'mark'),
    infinitives: set('log', 'add', 'record', 'note', 'mark'),
    linkers: set('to'),
    verbLinks: set('that'),
    stopListening: [['stop', 'listening']],
    pauseListening: [['pause', 'listening']],
    sessionFillers: set('please', 'now'),
  };
}

export interface WakeWords {
  wake: WakeLexicon;
  /** The strict parser's closed vocabulary less the wake spellings: every word a command may hold in wake mode. */
  vocabulary: ReadonlySet<string>;
}

/** The wake words of a language, from its committed wake data (or `config`, for tests). */
export function wakeWords(
  locale: SpeechLocale,
  config: WakeConfig = WAKE_CONFIGS[locale],
): WakeWords {
  const base = locale === 'pt-BR' ? ptLexicon(config) : enLexicon(config);
  const wake: WakeLexicon = { ...base, sequences: wakeSequences(config, locale, base) };
  const vocabulary = new Set(strictWords(locale).vocabulary);
  for (const spelling of wake.spellings) vocabulary.delete(spelling);
  return { wake, vocabulary };
}

const CACHE = new Map<SpeechLocale, WakeWords>();

/** `wakeWords` of the committed data, built once per language. */
export function committedWakeWords(locale: SpeechLocale): WakeWords {
  let words = CACHE.get(locale);
  if (!words) {
    words = wakeWords(locale);
    CACHE.set(locale, words);
  }
  return words;
}

/** One word as the parser compares it: normalized, punctuation removed. */
export const wakeKey = key;
