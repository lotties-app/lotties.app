import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { WAKE_CONFIGS } from '../../handsFree/wakeConfig';
import { LEXICONS } from '../lexicon';
import { numberTableWords, readNumbers, type SpeechLocale } from '../numberWords';
import { strictWords } from '../strictLexicon';
import { normalizeText } from '../tokens';
import { PHRASE_LIMITS } from './phraseFormat';
import type { IntentSpec } from './phraseIntents';

/*
 * The words of a voice phrase (docs/design/53-voice-synonym-catalog.md sections 2.2, 2.4, 2.5 point 6 and 4.1):
 * - `phraseKey`: the normalized key of the `phrase_key` column and of S4 (lower case, NFD with the marks removed,
 *   split on spaces, `{amount}` -> `#`), the same steps as the C# side;
 * - `phraseFormProblem` (S2): lower-case letters of the language in NFC, single spaces, 1 to 8 words, at most 60
 *   characters, one `{amount}` exactly when the intent takes it, and at least one other word with it; in English no
 *   part of a contraction typed without its apostrophe ("didn t");
 * - `lockedClassOf` (S3): no word of the locked classes of the live lexicon. A phrase never holds a medicine, a dose,
 *   a negation, delete or undo, another day or a report word, a time unit, a number word, a unit word outside the
 *   slot, a wake spelling, an ask form or a request verb, a yes/no confirmation word, a session-control word, (for an
 *   intent that writes) a question word, a word about another person ("mãe", "grandma"), or a measure the bottle does
 *   not read ("colheres", "cups"; right after `{amount}` only a unit or an allowed follower such as "de" or "of"). The
 *   class is the error code.
 * Pure; the classes are built once per language from the lexicons the parsers read, so they follow the code.
 */

export const AMOUNT_SLOT = '{amount}';
/** The slot in a key. */
export const AMOUNT_KEY = '#';

/** Letters of each language (lower case, NFC); anything else (digits, apostrophes, look-alikes) is refused. */
export const PHRASE_LETTERS: Readonly<Record<SpeechLocale, string>> = {
  'pt-BR': 'abcdefghijklmnopqrstuvwxyzçáàâãéêíóôõúü',
  en: 'abcdefghijklmnopqrstuvwxyz',
};

const LETTERS: Readonly<Record<SpeechLocale, RegExp>> = {
  'pt-BR': new RegExp(`^[${PHRASE_LETTERS['pt-BR']}]+$`, 'u'),
  en: new RegExp(`^[${PHRASE_LETTERS.en}]+$`, 'u'),
};

/** The normalized key of a phrase: lower case, no accents, single spaces, `{amount}` -> `#`. */
export function phraseKey(phrase: string): string {
  return phrase
    .normalize('NFC')
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((word) =>
      word === AMOUNT_SLOT ? AMOUNT_KEY : word.normalize('NFD').replace(/\p{M}/gu, ''),
    )
    .join(' ');
}

export type PhraseFormCode = 'phrase_form' | 'phrase_length' | 'amount_slot';

/**
 * English contractions typed without the apostrophe ("didn t", "she s"): the tokenizer opens "didn't" into "did not",
 * so the split spelling would hide a negation or a state from the parser. Not allowed (no apostrophes, design 53 2.2).
 */
export const CONTRACTION_PARTS: Readonly<Record<SpeechLocale, ReadonlySet<string>>> = {
  'pt-BR': new Set(),
  en: new Set(['t', 's', 're', 'll', 've', 'd', 'm']),
};

/** S2: what is wrong with the phrase's form for `spec`, or null. */
export function phraseFormProblem(
  phrase: string,
  locale: SpeechLocale,
  spec: IntentSpec,
): PhraseFormCode | null {
  if (phrase !== phrase.normalize('NFC') || phrase !== phrase.toLowerCase()) return 'phrase_form';
  const words = phrase.split(' ');
  if (words.some((word) => word !== AMOUNT_SLOT && !LETTERS[locale].test(word))) {
    return 'phrase_form';
  }
  if (words.some((word) => CONTRACTION_PARTS[locale].has(word))) return 'phrase_form';
  if (words.length > PHRASE_LIMITS.phraseWords || phrase.length > PHRASE_LIMITS.phraseChars) {
    return 'phrase_length';
  }
  const slots = words.filter((word) => word === AMOUNT_SLOT).length;
  if (slots !== (spec.amount ? 1 : 0)) return 'amount_slot';
  if (spec.amount && words.length < 2) return 'amount_slot';
  return null;
}

export type LockedClass =
  | 'medicine'
  | 'negation'
  | 'delete'
  | 'undo'
  | 'wake'
  | 'confirm'
  | 'session'
  | 'report'
  | 'time'
  | 'question'
  | 'person'
  | 'measure'
  | 'number'
  | 'unit';

type Seq = readonly string[];

interface ClassWords {
  words: ReadonlySet<string>;
  seqs: readonly Seq[];
  /** Word sequences inside which the class's single words do not count ("leite da mãe" is breast milk, not a person). */
  except: readonly Seq[];
}

interface LockedWords {
  classes: readonly (readonly [LockedClass, ClassWords])[];
  /** Questions (writes only): opening words that make a question ("did", "como"). */
  questionOpeners: ReadonlySet<string>;
  units: ReadonlySet<string>;
  /** Besides a unit, the only words that may come right after the slot (`measure` otherwise). */
  amountFollowers: ReadonlySet<string>;
}

/**
 * Undo said in other words (design 53 section 2.5: a phrase never maps an undo onto a command). English tap and speak
 * reads "cancel that" and "scratch that" as undo (voice/tapParser.ts `englishReading`): their verbs are undo words too;
 * the rest are ways to say "that was a mistake" ("cancela", "esquece isso", "foi engano", "errei", "oops"). Key form.
 */
const EXTRA_UNDO: Readonly<
  Record<SpeechLocale, { words: readonly string[]; seqs: readonly Seq[] }>
> = {
  'pt-BR': {
    words: [
      'cancela',
      'cancelar',
      'cancele',
      'cancelei',
      'cancelou',
      'cancelado',
      'cancelada',
      'esquece',
      'esqueca',
      'esquecer',
      'esqueci',
      'engano',
      'enganei',
      'enganou',
      'errei',
      'errou',
      'errado',
      'errada',
      'erro',
      'ops',
      'opa',
    ],
    seqs: [
      ['deixa', 'pra', 'la'],
      ['deixa', 'para', 'la'],
      ['deixe', 'pra', 'la'],
      ['deixe', 'para', 'la'],
    ],
  },
  en: {
    words: ['cancel', 'scratch', 'oops', 'whoops', 'mistake', 'nevermind'],
    seqs: [
      ['wrong', 'one'],
      ['never', 'mind'],
      ['my', 'bad'],
    ],
  },
};

/**
 * Words about someone other than the baby (design 53 section 2.1: "a mãe dormiu" must never log the baby's sleep):
 * family, neighbours, carers. Key form. "leite da mãe" stays allowed: the tokenizer reads it as breast milk
 * (voice/tokens.ts).
 */
const OTHER_PERSON: Readonly<
  Record<SpeechLocale, { words: readonly string[]; except: readonly Seq[] }>
> = {
  'pt-BR': {
    words: [
      'mae',
      'mamae',
      'mainha',
      'pai',
      'papai',
      'painho',
      'vo',
      'vovo',
      'avo',
      'avos',
      'irma',
      'irmao',
      'irmas',
      'irmaos',
      'tia',
      'tio',
      'titia',
      'titio',
      'prima',
      'primo',
      'vizinha',
      'vizinho',
      'vizinhos',
      'madrinha',
      'padrinho',
      'baba',
      'marido',
      'esposa',
    ],
    except: [['leite', 'da', 'mae']],
  },
  en: {
    words: [
      'mom',
      'mommy',
      'mum',
      'mummy',
      'mama',
      'mother',
      'dad',
      'daddy',
      'papa',
      'father',
      'grandma',
      'grandpa',
      'granny',
      'grandmother',
      'grandfather',
      'nana',
      'sister',
      'brother',
      'sibling',
      'aunt',
      'auntie',
      'uncle',
      'cousin',
      'neighbor',
      'neighbour',
      'nanny',
      'babysitter',
      'husband',
      'wife',
    ],
    except: [],
  },
};

/**
 * Measures the bottle does not know (a scoop, a cup, a spoon...): with one, the number is not millilitres or ounces, so
 * a phrase never holds one (design 53 section 2.4). Dose words ("dose", "gotas", "drops") are medicine words already.
 * Key form.
 */
const MEASURE: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': [
    'scoop',
    'scoops',
    'colher',
    'colheres',
    'colherada',
    'colheradas',
    'colherinha',
    'colherinhas',
    'medida',
    'medidas',
    'medidinha',
    'medidinhas',
    'medidor',
    'xicara',
    'xicaras',
    'copo',
    'copos',
    'copinho',
    'copinhos',
    'concha',
    'conchas',
    'dosador',
    'dosadores',
    'pitada',
    'pitadas',
  ],
  en: [
    'scoop',
    'scoops',
    'scoopful',
    'scoopfuls',
    'cup',
    'cups',
    'cupful',
    'cupfuls',
    'spoon',
    'spoons',
    'spoonful',
    'spoonfuls',
    'tablespoon',
    'tablespoons',
    'teaspoon',
    'teaspoons',
    'tbsp',
    'tsp',
    'glass',
    'glasses',
    'dropper',
    'droppers',
    'measure',
    'measures',
    'pint',
    'pints',
    'pinch',
  ],
};

/**
 * The only words, besides a volume unit, that may come right after `{amount}`: words that cannot be a measure ("de",
 * "of", "formula", "leite"). Anything else there is refused (`measure`): fail closed, so "{amount} colheres" or
 * "{amount} cups" never reads the number as millilitres or ounces. Key form.
 */
export const AMOUNT_FOLLOWERS: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': ['de', 'da', 'do', 'no', 'na', 'com', 'pra', 'para', 'leite', 'formula'],
  en: ['of', 'in', 'with', 'for', 'formula', 'milk', 'breast', 'breastmilk', 'pumped', 'expressed'],
};

/** "Already" asked without a question mark (voice/tapParser.ts `TAP_WORDS.already`): a question word for a write. */
const ALREADY: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': ['ja'],
  en: ['yet'],
};

/** Words skipped before a question opener (voice/commandParser.ts `OPENERS`). */
const OPENERS: ReadonlySet<string> = new Set([
  'hey',
  'ok',
  'okay',
  'lotties',
  'so',
  'um',
  'uh',
  'e',
  'entao',
  'ai',
]);

const words = (...lists: Iterable<string>[]): ReadonlySet<string> =>
  new Set(lists.flatMap((list) => [...list]));
const key = (text: string, locale: SpeechLocale) =>
  normalizeText(text, locale)
    .replace(/[^a-z0-9 ]/g, '')
    .split(' ')
    .filter(Boolean);

function build(locale: SpeechLocale): LockedWords {
  const lexicon = LEXICONS[locale];
  const strict = strictWords(locale);
  const wake = committedWakeWords(locale).wake;
  const config = WAKE_CONFIGS[locale];
  const session = [...wake.stopListening, ...wake.pauseListening];
  const sessionOnly = session.flat().filter((word) => !strict.vocabulary.has(word));
  const cls = (
    name: LockedClass,
    set: ReadonlySet<string>,
    seqs: readonly Seq[] = [],
    except: readonly Seq[] = [],
  ) => [name, { words: set, seqs, except }] as const;
  return {
    classes: [
      cls(
        'medicine',
        words(lexicon.medication, strict.medicine, strict.doseVerbs, strict.doseContext),
      ),
      cls('negation', lexicon.negation),
      cls('delete', lexicon.delete),
      cls('undo', words(lexicon.undo, EXTRA_UNDO[locale].words), EXTRA_UNDO[locale].seqs),
      cls('wake', words(wake.spellings, wake.verbs, wake.infinitives), [
        ...wake.askForms,
        ...wake.sequences,
      ]),
      cls(
        'confirm',
        words([...config.confirm.yes, ...config.confirm.no].flatMap((w) => key(w, locale))),
      ),
      cls('session', words(sessionOnly), session),
      cls(
        'report',
        words(lexicon.report, lexicon.otherDays, strict.requestReports, lexicon.pauseReport),
        [...lexicon.reportSeqs, ...lexicon.otherDaySeqs],
      ),
      cls('time', lexicon.timeUnits),
      cls('question', words(lexicon.questionWords, ALREADY[locale]), lexicon.questionSeqs),
      cls('person', words(OTHER_PERSON[locale].words), [], OTHER_PERSON[locale].except),
      cls('measure', words(MEASURE[locale])),
    ],
    questionOpeners: lexicon.questionOpeners,
    units: new Set(Object.keys(lexicon.volumeUnits)),
    amountFollowers: words(AMOUNT_FOLLOWERS[locale]),
  };
}

const CACHE = new Map<SpeechLocale, LockedWords>();

function lockedWords(locale: SpeechLocale): LockedWords {
  let locked = CACHE.get(locale);
  if (!locked) {
    locked = build(locale);
    CACHE.set(locale, locked);
  }
  return locked;
}

const seqAt = (keys: readonly string[], seq: Seq, i: number) =>
  seq.length > 0 && i + seq.length <= keys.length && seq.every((w, k) => keys[i + k] === w);

const holdsSeq = (keys: readonly string[], seq: Seq) => keys.some((_, i) => seqAt(keys, seq, i));

/** Whether a class holds the key words: one of its words outside its `except` sequences, or one of its sequences. */
function holdsClass(keys: readonly string[], { words: set, seqs, except }: ClassWords): boolean {
  const excepted = new Set<number>();
  keys.forEach((_, i) => {
    for (const seq of except) {
      if (seqAt(keys, seq, i)) seq.forEach((__, k) => excepted.add(i + k));
    }
  });
  return (
    keys.some((word, i) => !excepted.has(i) && set.has(word)) ||
    seqs.some((seq) => holdsSeq(keys, seq))
  );
}

/**
 * The word right after the slot is not a measure the bottle reads: neither a volume unit nor one of the allowed
 * followers (nothing after the slot is fine).
 */
const measureAfterSlot = (
  keys: readonly string[],
  units: ReadonlySet<string>,
  followers: ReadonlySet<string>,
) =>
  keys.some(
    (word, i) =>
      word === AMOUNT_KEY &&
      keys[i + 1] !== undefined &&
      !units.has(keys[i + 1]) &&
      !followers.has(keys[i + 1]),
  );

/** A single word that reads as a number on its own ("dois", "cento", "hundred"; never the articles "um", "a"). */
export const isNumberWord = (word: string, locale: SpeechLocale) =>
  readNumbers([word], locale, () => false).tokens[0]?.value !== undefined;

/** The locked words of `locale` as data, in the order `lockedClassOf` checks them (exported for the server, V3). */
export interface LockedWordsData {
  classes: readonly {
    name: LockedClass;
    words: readonly string[];
    sequences: readonly (readonly string[])[];
    /** Word sequences inside which the class's single words do not count. */
    except: readonly (readonly string[])[];
    /** Checked only for an intent that writes. */
    writesOnly: boolean;
  }[];
  /** Words that read as a number on their own (`number`). */
  numberWords: readonly string[];
  /** Volume unit words (`unit`, allowed only right after the slot). */
  unitWords: readonly string[];
  /** Besides a unit word, the only words allowed right after the slot (`measure` otherwise). */
  amountFollowers: readonly string[];
  /** Words skipped before a question opener. */
  openers: readonly string[];
  /** A first word (after the openers) that makes a question (`question`, writes only). */
  questionOpeners: readonly string[];
}

const sorted = (words: Iterable<string>) =>
  [...new Set(words)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const sortedSeqs = (seqs: readonly Seq[]) =>
  sorted(seqs.filter((seq) => seq.length > 0).map((seq) => seq.join(' '))).map((seq) =>
    seq.split(' '),
  );

/** `lockedClassOf`'s words of `locale`, sorted, for the exported rules file (phraseRules.ts). */
export function lockedWordsData(locale: SpeechLocale): LockedWordsData {
  const locked = lockedWords(locale);
  return {
    classes: locked.classes.map(([name, { words: set, seqs, except }]) => ({
      name,
      words: sorted(set),
      sequences: sortedSeqs(seqs),
      except: sortedSeqs(except),
      writesOnly: name === 'question',
    })),
    numberWords: sorted(numberTableWords(locale).filter((word) => isNumberWord(word, locale))),
    unitWords: sorted(locked.units),
    amountFollowers: sorted(locked.amountFollowers),
    openers: sorted(OPENERS),
    questionOpeners: sorted(locked.questionOpeners),
  };
}

/**
 * S3: the first locked class a phrase holds, or null. `writes`: the question words are locked too. Run on the key
 * words (`phraseKey`, the slot as `#`); a unit word is allowed only right after the slot, and right after the slot
 * only a unit word or an allowed follower may stand (`measure`).
 */
export function lockedClassOf(
  phrase: string,
  locale: SpeechLocale,
  writes: boolean,
): LockedClass | null {
  const keys = phraseKey(phrase).split(' ').filter(Boolean);
  const locked = lockedWords(locale);
  for (const [name, cls] of locked.classes) {
    if (name === 'question' && !writes) continue;
    if (holdsClass(keys, cls)) return name;
  }
  if (keys.some((word) => word !== AMOUNT_KEY && isNumberWord(word, locale))) return 'number';
  if (keys.some((word, i) => locked.units.has(word) && keys[i - 1] !== AMOUNT_KEY)) return 'unit';
  if (measureAfterSlot(keys, locked.units, locked.amountFollowers)) return 'measure';
  if (writes) {
    const first = keys.find((word) => !OPENERS.has(word));
    if (first !== undefined && locked.questionOpeners.has(first)) return 'question';
  }
  return null;
}

/**
 * The words that refuse before any phrase is tried, whatever the caller's reading said (design 53 section 2.5): a
 * medicine or a dose, a negation, delete, undo.
 */
export function holdsHardRefusal(tokenWords: readonly string[], locale: SpeechLocale): boolean {
  const hard: ReadonlySet<LockedClass> = new Set(['medicine', 'negation', 'delete', 'undo']);
  return lockedWords(locale).classes.some(
    ([name, cls]) => hard.has(name) && holdsClass(tokenWords, cls),
  );
}
