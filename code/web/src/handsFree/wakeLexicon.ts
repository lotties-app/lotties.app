import type { SpeechLocale } from '../voice/numberWords';
import { APPROX, BREAST_MILK, FORMULA, normalizeText } from '../voice/tokens';
import { LEXICONS, type Lexicon } from '../voice/lexicon';
import { WAKE_CONFIG, type WakeConfig } from './wakeConfig';

/*
 * The words the wake word mode adds to the hands-free parser (docs/design/51-wake-word.md sections 4.1 and 5, step 1),
 * after normalization (lower case, no accents, as voice/tokens.ts writes them). They are read only by
 * handsFree/wakeParser.ts; tap and speak (voice/commandParser.ts) never sees them.
 *
 * - The wake form is stripped only at the start: an ask form ("peça ao"), a spelling of "lótis" (wakeConfig.json
 *   `recognized`), then a request verb ("marque", "anote", "para registrar") and "que". Only the imperative and the
 *   infinitive are requests; every other form of these verbs ("marcou", "anotei", "pediu", "registrando") is a report,
 *   so "o lótis marcou a fralda" never logs.
 * - `states`: a copula, a gerund or a participle describes the baby ("ela está dormindo", "tá acordada", "mamando"):
 *   in wake mode a description from the TV or the room is not a command (tap and speak keeps its meaning).
 * - `vocabulary`: in wake mode every word of a command must be one the parser reads (the closed vocabulary): "comprei
 *   uma mamadeira de 250 ml", "o cachorro fez xixi" and "120 ml de amoxicilina" carry a word no command has, so
 *   nothing is logged. A wake spelling is never in it: "lotes" after the start makes the sentence TV talk.
 */

type Seq = readonly string[];

export interface WakeLexicon {
  /** Normalized spellings of "lótis" the command recogniser may write. */
  spellings: ReadonlySet<string>;
  /** "ok", "ei": skipped only right before an ask form or a spelling ("ok lótis, dormiu"). */
  openers: ReadonlySet<string>;
  /** "peça ao", "ask": said right before a spelling. */
  askForms: readonly Seq[];
  /** Request verbs, imperative or infinitive ("marque", "marcar"). */
  verbs: ReadonlySet<string>;
  /** Infinitives that may follow "para" / "to" after an ask form ("peça ao lótis para marcar"). */
  infinitives: ReadonlySet<string>;
  /** "para", "pra", "to": only before an infinitive request verb (else "para" stays the stop verb). */
  linkers: ReadonlySet<string>;
  /** Said after a request verb: "anote que ela dormiu". */
  verbLinks: ReadonlySet<string>;
  /** Every other form of the request and ask verbs: a report about the app, never a command. */
  requestReports: ReadonlySet<string>;
  /** Copulas, gerunds and participles: a description, never a command in wake mode. */
  states: ReadonlySet<string>;
  /** "pare de ouvir" / "stop listening": the session ends (writes nothing). */
  stopListening: readonly Seq[];
  /** "pausa a escuta" / "pause listening": the session pauses (writes nothing). */
  pauseListening: readonly Seq[];
  /** The only other words a session command may hold. */
  sessionFillers: ReadonlySet<string>;
  /** The only other words "desfazer" may hold in wake mode (no subject: "ela desfaz isso" is a statement). */
  undoWords: ReadonlySet<string>;
  /**
   * Words a command never starts with: what follows "lotes de" / "lote da" on TV ("lotes de fralda de cocô" wakes on
   * "lotes", and the command recogniser hears "de fralda de cocô").
   */
  fragmentStarts: ReadonlySet<string>;
  /** The stop verbs a bare stop needs in wake mode ("parou", not "pronto" or "fim" alone). */
  bareStopVerbs: ReadonlySet<string>;
  /** Words a bottle needs besides an amount in wake mode: a dose said in ml is never a bottle. */
  bottleWords: ReadonlySet<string>;
  /** Words of the two questions that no other role of the lexicon lists. */
  questionVocabulary: ReadonlySet<string>;
  /** Other words of the step-1 commands the lexicon has no role for ("troquei a fralda", "fell asleep"). */
  extraVocabulary: ReadonlySet<string>;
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

const PT_REQUEST_REPORTS = [
  // marcar
  'marcou',
  'marquei',
  'marcaram',
  'marcamos',
  'marcava',
  'marcado',
  'marcada',
  'marcados',
  'marcadas',
  'marcando',
  'marcaria',
  'marcara',
  // anotar
  'anotou',
  'anotei',
  'anotaram',
  'anotamos',
  'anotava',
  'anotado',
  'anotada',
  'anotados',
  'anotadas',
  'anotando',
  'anotaria',
  'anotara',
  // registrar
  'registrou',
  'registrei',
  'registraram',
  'registramos',
  'registrava',
  'registrado',
  'registrada',
  'registrados',
  'registradas',
  'registrando',
  'registraria',
  'registrara',
  // pedir
  'pediu',
  'pedi',
  'pediram',
  'pedimos',
  'pedia',
  'pedido',
  'pedindo',
  'pediria',
];

function ptLexicon(config: WakeConfig): WakeLexicon {
  const locale: SpeechLocale = 'pt-BR';
  return {
    spellings: recognizedSpellings(config, locale),
    openers: set('ok', 'okay', 'ei', 'oi', 'ola', 'e'),
    askForms: config.recognized.askForms.map((form) => seq(form, locale)),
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
    requestReports: set(...PT_REQUEST_REPORTS),
    states: set(
      // copulas ("é" is checked on the text: without its accent it is "e", "and")
      'esta',
      'ta',
      'estava',
      'estao',
      'estavam',
      'esteve',
      'era',
      'sao',
      'fica',
      'ficou',
      'continua',
      'segue',
      // gerunds and participles of the command verbs
      'dormindo',
      'cochilando',
      'adormecida',
      'adormecido',
      'acordada',
      'acordado',
      'acordando',
      'despertando',
      'mamando',
      'amamentando',
      'tomando',
      'bebendo',
      'chorando',
    ),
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
    undoWords: set(
      'isso',
      'esse',
      'essa',
      'ultimo',
      'ultima',
      'registro',
      'por',
      'favor',
      'o',
      'a',
    ),
    fragmentStarts: set('de', 'da', 'do', 'das', 'dos', 'em', 'num', 'numa', 'pelo', 'pela'),
    bareStopVerbs: set('parou', 'terminou', 'acabou', 'encerrou'),
    bottleWords: set('mamadeira', 'mamadeiras', 'mamadeirinha', 'leite', FORMULA, BREAST_MILK),
    questionVocabulary: set('foi', 'hoje', 'tempo', 'que', 'faz', 'desde', 'ela', 'ele'),
    extraVocabulary: set('troquei', 'trocou', 'troque', 'troca', 'trocar'),
  };
}

function enLexicon(config: WakeConfig): WakeLexicon {
  const locale: SpeechLocale = 'en';
  return {
    spellings: recognizedSpellings(config, locale),
    openers: set('ok', 'okay', 'hey', 'hi'),
    askForms: [['ask']],
    verbs: set('log', 'add', 'record', 'note', 'mark'),
    infinitives: set('log', 'add', 'record', 'note', 'mark'),
    linkers: set('to'),
    verbLinks: set('that'),
    requestReports: set(
      'logged',
      'logging',
      'logs',
      'added',
      'adding',
      'adds',
      'recorded',
      'recording',
      'records',
      'noted',
      'noting',
      'notes',
      'marked',
      'marking',
      'marks',
      'asked',
      'asking',
      'asks',
    ),
    states: set(
      'is',
      'was',
      'are',
      'were',
      'am',
      'been',
      'being',
      'sleeping',
      'napping',
      'waking',
      'awake',
      'drinking',
      'crying',
      'peeing',
      'pooping',
    ),
    stopListening: [['stop', 'listening']],
    pauseListening: [['pause', 'listening']],
    sessionFillers: set('please', 'now'),
    undoWords: set('that', 'this', 'last', 'entry', 'please', 'the'),
    fragmentStarts: set('of', 'for', 'from', 'in', 'at'),
    bareStopVerbs: set('stop', 'stopped', 'finished', 'ended'),
    bottleWords: set('bottle', 'bottles', 'milk', FORMULA, BREAST_MILK),
    questionVocabulary: set('was', 'today', 'did', 'she', 'he', 'since', 'the', 'have', 'has'),
    extraVocabulary: set('fell', 'changed', 'change'),
  };
}

/** Words of a sequence list, flat. */
const seqWords = (seqs: readonly Seq[]) => seqs.flat();

/**
 * Every word a command may hold in wake mode: the roles the parser reads (voice/lexicon.ts), the joined tokens, and the
 * two questions' words; never a wake spelling (a negation, a report or a medicine word refuses before it is read).
 */
function vocabularyOf(lexicon: Lexicon, wake: WakeLexicon): ReadonlySet<string> {
  const roles: Iterable<string>[] = [
    lexicon.fillers,
    lexicon.bottle,
    lexicon.milk,
    lexicon.drink,
    Object.keys(lexicon.volumeUnits),
    lexicon.breast,
    lexicon.feed,
    lexicon.pastFeed,
    lexicon.start,
    lexicon.stop,
    lexicon.weakStop,
    lexicon.bareStop,
    seqWords(lexicon.nursingStopSeqs),
    lexicon.left,
    lexicon.right,
    lexicon.sideNouns,
    lexicon.quality,
    lexicon.sleepStart,
    seqWords(lexicon.sleepStartSeqs),
    lexicon.sleepEnd,
    seqWords(lexicon.sleepEndSeqs),
    lexicon.sleepObjects,
    lexicon.diaper,
    lexicon.wet,
    lexicon.wetWithDiaper,
    lexicon.dirty,
    lexicon.dirtyWithDiaper,
    lexicon.bothWithDiaper,
    lexicon.undo,
    lexicon.undoFillers,
    lexicon.pause,
    lexicon.resume,
    ...Object.values(lexicon.pauseTargets),
    lexicon.pauseFillers,
    lexicon.questionWords,
    seqWords(lexicon.questionSeqs),
    seqWords(lexicon.amountQuestion),
    seqWords(lexicon.sinceQuestion),
    lexicon.milkTopic,
    lexicon.last,
    lexicon.feedTopic,
    lexicon.when,
    wake.questionVocabulary,
    wake.extraVocabulary,
    [BREAST_MILK, FORMULA, APPROX],
  ];
  const words = new Set(roles.flatMap((role) => [...role]));
  for (const spelling of wake.spellings) words.delete(spelling);
  return words;
}

export interface WakeWords {
  wake: WakeLexicon;
  vocabulary: ReadonlySet<string>;
}

/** The wake words of a language, from the committed wake data (or `config`, for tests). */
export function wakeWords(locale: SpeechLocale, config: WakeConfig = WAKE_CONFIG): WakeWords {
  const wake = locale === 'pt-BR' ? ptLexicon(config) : enLexicon(config);
  return { wake, vocabulary: vocabularyOf(LEXICONS[locale], wake) };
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
