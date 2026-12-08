import { LEXICONS, type Lexicon } from './lexicon';
import type { SpeechLocale } from './numberWords';
import { APPROX, BREAST_MILK, FORMULA } from './tokens';

/*
 * The words of the strict parser (voice/strictParser.ts; docs/design/51-wake-word.md section 5.1): what a command said
 * without a tap may hold, after normalization (lower case, no accents). The wake word mode and tap and speak
 * (voice/tapParser.ts) both parse strictly.
 *
 * - `requestReports`: every form of the request verbs but the imperative and the infinitive ("o lótis marcou a fralda").
 * - `states`: copulas, gerunds and participles: a description ("ela está dormindo"), not a command.
 * - `medicine`: more medicine and dose signals than the tap list (generic and Brazilian brand names, forms, routes,
 *   units). Never complete: a medicine it lacks is still refused by the closed vocabulary (`vocabulary`), only with
 *   another reason.
 * - `vocabulary`: every word a command may hold (the closed vocabulary); `seqOnly`: words valid only inside their
 *   sequence ("pegou" only in "pegou no sono").
 */

type Seq = readonly string[];

export interface StrictWords {
  requestReports: ReadonlySet<string>;
  states: ReadonlySet<string>;
  medicine: ReadonlySet<string>;
  /** Verbs that give a dose ("dei", "tomou"): with a temperature or a dose unit they are a medicine. */
  doseVerbs: ReadonlySet<string>;
  /** Said with a dose verb they are a medicine ("deu antitérmico com 38 graus"). */
  doseContext: ReadonlySet<string>;
  /** A command never starts with these: the rest of "lotes de fralda" on TV. */
  fragmentStarts: ReadonlySet<string>;
  /** The only other words "desfazer" may hold (never a subject: "ela desfaz isso"). */
  undoWords: ReadonlySet<string>;
  /** A bottle needs one of these besides an amount: a dose said in ml is never a bottle. */
  bottleWords: ReadonlySet<string>;
  /** Plural bottle words: a count of bottles, never one bottle. */
  bottlePlurals: ReadonlySet<string>;
  /** A breastfeed start needs one of these: a side word alone ("à direita") is not a breastfeed. */
  nursingWords: ReadonlySet<string>;
  /** "troquei": only with a diaper. */
  changeVerbs: ReadonlySet<string>;
  /** The number connector ("cento e" cut short). */
  connector: string;
  /** Words of the two questions that no other role of the lexicon lists. */
  questionVocabulary: ReadonlySet<string>;
  /** Other words of the step-1 commands the lexicon has no role for. */
  extraVocabulary: ReadonlySet<string>;
  /** Every word a command may hold. */
  vocabulary: ReadonlySet<string>;
  /** Words of the vocabulary that are valid only inside one of `sequences`. */
  seqOnly: ReadonlySet<string>;
  sequences: readonly Seq[];
}

const set = (...words: string[]): ReadonlySet<string> => new Set(words);

const forms = (stem: string, endings: readonly string[]) => endings.map((e) => `${stem}${e}`);
const AR_REPORTS = [
  'ou',
  'ei',
  'aram',
  'amos',
  'ava',
  'avam',
  'ado',
  'ada',
  'ados',
  'adas',
  'ando',
  'aria',
  'ara',
];

const PT_MEDICINE = [
  // kinds, forms, routes, units
  'remedio',
  'remedios',
  'medicamento',
  'medicamentos',
  'medicacao',
  'medicacoes',
  'dose',
  'doses',
  'dosagem',
  'gota',
  'gotas',
  'gotinha',
  'gotinhas',
  'comprimido',
  'comprimidos',
  'capsula',
  'capsulas',
  'supositorio',
  'xarope',
  'xaropinho',
  'soro',
  'vitamina',
  'vitaminas',
  'suplemento',
  'probiotico',
  'vacina',
  'vacinas',
  'injecao',
  'inalacao',
  'nebulizacao',
  'puff',
  'puffs',
  'jato',
  'jatos',
  'bombinha',
  'spray',
  'colirio',
  'antibiotico',
  'antitermico',
  'analgesico',
  'antialergico',
  'antiinflamatorio',
  'anti',
  'mg',
  'miligrama',
  'miligramas',
  'mcg',
  // generic names
  'paracetamol',
  'acetaminofeno',
  'dipirona',
  'ibuprofeno',
  'amoxicilina',
  'azitromicina',
  'cefalexina',
  'clavulanato',
  'loratadina',
  'desloratadina',
  'cetirizina',
  'hidroxizina',
  'prednisolona',
  'dexametasona',
  'betametasona',
  'salbutamol',
  'fenoterol',
  'budesonida',
  'simeticona',
  'dimeticona',
  'domperidona',
  'ondansetrona',
  'bromoprida',
  'metoclopramida',
  'omeprazol',
  'ranitidina',
  'nistatina',
  'metronidazol',
  'albendazol',
  'mebendazol',
  'ivermectina',
  'nimesulida',
  'ferro',
  'ferroso',
  'colecalciferol',
  'dramin',
  'dimenidrinato',
  // Brazilian brand names
  'novalgina',
  'tylenol',
  'dorflex',
  'buscopan',
  'luftal',
  'alivium',
  'advil',
  'predsim',
  'aerolin',
  'berotec',
  'clenil',
  'vonau',
  'plasil',
  'motilium',
  'polaramine',
  'histamin',
  'allegra',
  'claritin',
  'zyrtec',
  'flagyl',
  'zentel',
  'colikids',
  'addera',
  'depura',
  'protovit',
  'sorine',
  'rinosoro',
  'neosoro',
  'naridrin',
  'decongex',
  'nebacetin',
  'bepantol',
  'hipoglos',
  'dermodex',
  'nistatin',
  // fix round 1 of tap and speak (a tester's sentences): forms, routes and names it lacked
  'remedinho',
  'remedinhos',
  'pomada',
  'pomadas',
  'pomadinha',
  'creme',
  'nebulizar',
  'nebulizei',
  'nebulizou',
  'nebulizando',
  'nebulizador',
  'inalar',
  'inalei',
  'inalou',
  'inalando',
  'inalador',
  'termometro',
  'sache',
  'saches',
  'fisiologico',
  'narina',
  'narinas',
  'glicerina',
  'atrovent',
  'maresis',
  'daktarin',
  'amoxil',
  'clavulin',
  'zitromax',
  'floratil',
  'enterogermina',
  'probiatop',
  'biogaia',
  'bigaia',
  'noripurum',
  'neutrofer',
  'decadron',
  'desalex',
  'hixizine',
  'lactulona',
  'muvinlax',
  'pedialyte',
  // fix round 2
  'magnesia',
  'bactrim',
  'novamox',
  'hidrafix',
  'tamiflu',
  'cataflam',
  'fluimucil',
  'benzetacil',
  'simeco',
  'klaricid',
  'manipulado',
  'manipulada',
  'manipulados',
  'manipuladas',
];

const EN_MEDICINE = [
  'medicine',
  'medicines',
  'medication',
  'meds',
  'dose',
  'doses',
  'dosage',
  'drop',
  'drops',
  'tablet',
  'tablets',
  'pill',
  'pills',
  'capsule',
  'capsules',
  'suppository',
  'syrup',
  'saline',
  'vitamin',
  'vitamins',
  'supplement',
  'probiotic',
  'vaccine',
  'shot',
  'injection',
  'inhaler',
  'puff',
  'puffs',
  'spray',
  'antibiotic',
  'antibiotics',
  'prescription',
  'prescriptions',
  'mg',
  'milligram',
  'milligrams',
  'mcg',
  'acetaminophen',
  'paracetamol',
  'ibuprofen',
  'amoxicillin',
  'cetirizine',
  'loratadine',
  'simethicone',
  'tylenol',
  'motrin',
  'advil',
  'zyrtec',
  'claritin',
  'benadryl',
  'mylicon',
  // fix round 1 of tap and speak
  'ointment',
  'ointments',
  'cream',
  'shots',
  'nebulizer',
  'nebulize',
  'nebulized',
  'inhaled',
  'thermometer',
  'electrolyte',
  'electrolytes',
  'pedialyte',
  'gripe',
  'zarbees',
  'amoxil',
  'atrovent',
  // fix round 2
  'magnesia',
  'compounded',
  'tamiflu',
  'bactrim',
  // English tap and speak (an audit of UK and US medicine and care-product words)
  'calpol',
  'nurofen',
  'gaviscon',
  'infacol',
  'dioralyte',
  'piriton',
  'sudocrem',
  'bepanthen',
  'metanium',
  'bonjela',
  'abidec',
  'dalivit',
  'dentinox',
  'movicol',
  'lactulose',
  'augmentin',
  'cefdinir',
  'omnicef',
  'pepcid',
  'zantac',
  'prilosec',
  'desitin',
  'aquaphor',
  'vicks',
  'vaccines',
  'jab',
  'jabs',
  'mmr',
  'teaspoon',
  'teaspoons',
  'tablespoon',
  'tablespoons',
  'sachet',
  'sachets',
];

function ptWords(): Omit<StrictWords, 'vocabulary' | 'seqOnly' | 'sequences'> {
  return {
    requestReports: set(
      ...forms(
        'marc',
        AR_REPORTS.filter((e) => e !== 'ei'),
      ),
      'marquei',
      ...forms('anot', AR_REPORTS),
      ...forms('registr', AR_REPORTS),
      'pediu',
      'pedi',
      'pediram',
      'pedimos',
      'pedia',
      'pedido',
      'pedindo',
      'pediria',
    ),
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
    medicine: set(...PT_MEDICINE),
    doseVerbs: set(
      'dei',
      'deu',
      'dar',
      'demos',
      'tomou',
      'tomar',
      'tomei',
      'toma',
      'pinguei',
      'pingou',
    ),
    doseContext: set('graus', 'grau', 'febre', 'temperatura', 'colica', 'colicas'),
    fragmentStarts: set('de', 'da', 'do', 'das', 'dos', 'em', 'num', 'numa', 'pelo', 'pela', 'com'),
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
    bottleWords: set('mamadeira', 'mamadeirinha', 'leite', FORMULA, BREAST_MILK),
    bottlePlurals: set('mamadeiras'),
    nursingWords: set(
      'peito',
      'peitos',
      'seio',
      'seios',
      'mamar',
      'mamada',
      'amamentar',
      'amamentacao',
    ),
    changeVerbs: set('troquei', 'trocou', 'troque', 'troca', 'trocar'),
    connector: 'e',
    questionVocabulary: set(
      ...['foi', 'hoje', 'tempo', 'que', 'faz', 'desde', 'ela', 'ele'],
      // The last-sleep question: "há quanto tempo ela está dormindo", "faz quanto tempo que ela dorme".
      ...['ha', 'esta', 'dorme', 'era', 'fez'],
    ),
    extraVocabulary: set('troquei', 'trocou', 'troque', 'troca', 'trocar'),
  };
}

function enWords(): Omit<StrictWords, 'vocabulary' | 'seqOnly' | 'sequences'> {
  return {
    requestReports: set(
      ...[
        'logged',
        'logging',
        'logs',
        'added',
        'adding',
        'adds',
        'recorded',
        'recording',
        'records',
      ],
      ...['noted', 'noting', 'notes', 'marked', 'marking', 'marks', 'asked', 'asking', 'asks'],
    ),
    states: set(
      ...['is', 'was', 'are', 'were', 'am', 'been', 'being', 'sleeping', 'napping', 'waking'],
      ...['awake', 'drinking', 'crying', 'peeing', 'pooping'],
    ),
    medicine: set(...EN_MEDICINE),
    doseVerbs: set('gave', 'give', 'took', 'take', 'had'),
    doseContext: set('degrees', 'degree', 'fever', 'temperature'),
    fragmentStarts: set('of', 'for', 'from', 'in', 'at', 'with'),
    undoWords: set('that', 'this', 'last', 'entry', 'please', 'the'),
    bottleWords: set('bottle', 'milk', FORMULA, BREAST_MILK),
    bottlePlurals: set('bottles'),
    nursingWords: set(
      'breast',
      'breasts',
      'breastfeeding',
      'breastfeed',
      'nursing',
      'nurse',
      'feed',
      'feeding',
      'boob',
      'boobs',
    ),
    changeVerbs: set('changed', 'change'),
    connector: 'and',
    questionVocabulary: set(
      ...['was', 'today', 'did', 'she', 'he', 'since', 'the', 'have', 'has'],
      // The last-diaper and last-sleep questions: "how long has she been sleeping", "is she asleep", "a diaper".
      ...['been', 'is', 'a', 'her', 'his', 'baby', 'up', 'fall', 'go', 'down', 'change'],
    ),
    extraVocabulary: set('fell', 'changed', 'change'),
  };
}

/** Phrases the parser reads through a single word whose other words make sense only there ("woke up"). */
const EXTRA_SEQUENCES: Readonly<Record<SpeechLocale, readonly Seq[]>> = {
  'pt-BR': [],
  en: [
    ['woke', 'up'],
    ['wake', 'up'],
    ['woken', 'up'],
  ],
};

/** Every sequence of the lexicon whose words make sense only together. */
const sequencesOf = (lexicon: Lexicon, locale: SpeechLocale): Seq[] => [
  ...lexicon.nursingStopSeqs,
  ...lexicon.sleepStartSeqs,
  ...lexicon.sleepEndSeqs,
  ...EXTRA_SEQUENCES[locale],
];

/** The single-word roles the parser reads. */
function singleRoles(
  lexicon: Lexicon,
  words: Omit<StrictWords, 'vocabulary' | 'seqOnly' | 'sequences'>,
) {
  return [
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
    lexicon.left,
    lexicon.right,
    lexicon.sideNouns,
    lexicon.quality,
    lexicon.sleepStart,
    lexicon.sleepEnd,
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
    lexicon.questionSeqs.flat(),
    lexicon.amountQuestion.flat(),
    lexicon.sinceQuestion.flat(),
    lexicon.milkTopic,
    lexicon.last,
    lexicon.feedTopic,
    lexicon.when,
    lexicon.next,
    lexicon.today,
    lexicon.sleepTopic,
    words.questionVocabulary,
    words.extraVocabulary,
    [BREAST_MILK, FORMULA, APPROX],
  ];
}

function build(locale: SpeechLocale): StrictWords {
  const lexicon = LEXICONS[locale];
  const words = locale === 'pt-BR' ? ptWords() : enWords();
  const single = new Set(singleRoles(lexicon, words).flatMap((role) => [...role]));
  const sequences = sequencesOf(lexicon, locale);
  const seqWords = new Set(sequences.flat());
  const seqOnly = new Set([...seqWords].filter((word) => !single.has(word)));
  return { ...words, vocabulary: new Set([...single, ...seqWords]), seqOnly, sequences };
}

const CACHE = new Map<SpeechLocale, StrictWords>();

/** The strict words of a language, built once. */
export function strictWords(locale: SpeechLocale): StrictWords {
  let words = CACHE.get(locale);
  if (!words) {
    words = build(locale);
    CACHE.set(locale, words);
  }
  return words;
}
