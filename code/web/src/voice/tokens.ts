import { readNumbers, type SpeechLocale, type Token } from './numberWords';

/*
 * Text to tokens for the hands-free parser: lower case, accents removed ("cocô" -> "coco"), English
 * contractions opened ("didn't" -> "did not"), punctuation dropped (a question mark is remembered),
 * multi-word names joined ("leite materno" -> one token, so "peito" in "leite do peito" is not a
 * breast side), "acabou de dormir" read as "dormiu" (`JUST_DID`), then numbers read (numberWords.ts). Pure.
 */

/** Joined names: content of a bottle and the fluid ounce. */
export const BREAST_MILK = '§breastmilk';
export const FORMULA = '§formula';
/** "mais ou menos", "about": an approximate amount is still the amount said. */
export const APPROX = '§approx';
/** A clock time such as "3:15" or "15h30". */
export const CLOCK = '§clock';

type Phrase = readonly [readonly string[], readonly string[]];

/**
 * "Just did" (pt-BR): "acabou de dormir" / "acaba de dormir" is "dormiu", the event happened now; "acabou de mamar",
 * "acaba de mamar", "terminou de mamar" and "termina de mamar" are "parou de mamar" (docs/design/49b section 3c, fix
 * round 1). Each becomes its finite past, so it is a statement that could be a question (voice/statementShape.ts) and
 * never the opposite action ("acaba de dormir" once ended the running sleep). Any other "acabar" / "terminar" + "de" +
 * a verb is read by nobody: `Tokenized.unreadJustDid`.
 */
const JUST_DID: readonly Phrase[] = (['acabou', 'acaba'] as const)
  .flatMap((form): Phrase[] => [
    [
      [form, 'de', 'pegar', 'no', 'sono'],
      ['pegou', 'no', 'sono'],
    ],
    [[form, 'de', 'dormir'], ['dormiu']],
    [[form, 'de', 'adormecer'], ['adormeceu']],
    [[form, 'de', 'acordar'], ['acordou']],
    [
      [form, 'de', 'mamar'],
      ['parou', 'de', 'mamar'],
    ],
    [[form, 'de', 'fazer'], ['fez']],
  ])
  .concat(
    (['terminou', 'termina'] as const).map((form): Phrase => [
      [form, 'de', 'mamar'],
      ['parou', 'de', 'mamar'],
    ]),
  );

/** A form of "acabar" or "terminar" ("acabei", "acabamos", "termina", "terminando"...). */
const JUST_DID_VERB = /^(acab|termin)[a-z]*$/;
/** An infinitive ("dormir", "tomar", "fazer", "pôr"). */
const INFINITIVE = /^([a-z]{2,}(ar|er|ir)|por)$/;

/** Longest first within a locale; applied left to right. */
const PHRASES: Readonly<Record<SpeechLocale, readonly Phrase[]>> = {
  'pt-BR': [
    [['leite', 'do', 'peito'], [BREAST_MILK]],
    [['leite', 'de', 'peito'], [BREAST_MILK]],
    [['leite', 'da', 'mae'], [BREAST_MILK]],
    [['leite', 'materno'], [BREAST_MILK]],
    [['leite', 'ordenhado'], [BREAST_MILK]],
    [['leite', 'artificial'], [FORMULA]],
    [['formula', 'infantil'], [FORMULA]],
    [['formula'], [FORMULA]],
    [['oncas', 'fluidas'], ['oz']],
    [['onca', 'fluida'], ['oz']],
    [['fl', 'oz'], ['oz']],
    [['mais', 'ou', 'menos'], [APPROX]],
    [['cerca', 'de'], [APPROX]],
    [['aproximadamente'], [APPROX]],
    [['uns'], [APPROX]],
    [['umas'], [APPROX]],
    ...JUST_DID,
    // An iPhone hearing of "pegou no sono" (docs/design/49b section 3c): only this exact verb sequence.
    [
      ['pegou', 'um', 'sono'],
      ['pegou', 'no', 'sono'],
    ],
  ],
  en: [
    [['breast', 'milk'], [BREAST_MILK]],
    [['pumped', 'milk'], [BREAST_MILK]],
    [['expressed', 'milk'], [BREAST_MILK]],
    [['breastmilk'], [BREAST_MILK]],
    [['formula'], [FORMULA]],
    [['fluid', 'ounces'], ['oz']],
    [['fluid', 'ounce'], ['oz']],
    [['fl', 'oz'], ['oz']],
    // "about to" stays a future marker (kept as it is), "about 120" is an approximate amount.
    [
      ['about', 'to'],
      ['about', 'to'],
    ],
    [['about'], [APPROX]],
    [['around'], [APPROX]],
    [['roughly'], [APPROX]],
    [['approximately'], [APPROX]],
  ],
};

const CONTRACTIONS: readonly (readonly [RegExp, string])[] = [
  [/n't\b/g, ' not'],
  [/'ll\b/g, ' will'],
  [/'re\b/g, ' are'],
  [/'s\b/g, ' is'],
  [/'m\b/g, ' am'],
  [/'ve\b/g, ' have'],
  [/'d\b/g, ' would'],
];

export interface Tokenized {
  tokens: Token[];
  words: string[];
  questionMark: boolean;
  invalidNumber: boolean;
  /**
   * pt-BR: "acabar" / "terminar" + "de" + a verb that no "just did" phrase reads ("termina de dormir", "acabei de
   * mamar", "acaba de tomar a mamadeira"): what it means cannot be told apart, so the strict parser refuses it.
   */
  unreadJustDid: boolean;
}

function replacePhrases(words: readonly string[], phrases: readonly Phrase[]): string[] {
  const out: string[] = [];
  let index = 0;
  outer: while (index < words.length) {
    for (const [from, to] of phrases) {
      if (from.every((word, offset) => words[index + offset] === word)) {
        out.push(...to);
        index += from.length;
        continue outer;
      }
    }
    out.push(words[index]);
    index += 1;
  }
  return out;
}

/** Lower case, no accents, English contractions opened, digits split from letters. */
export function normalizeText(text: string, locale: SpeechLocale): string {
  let s = text.toLowerCase().replace(/[’`´]/g, "'");
  if (locale === 'en') {
    for (const [pattern, replacement] of CONTRACTIONS) s = s.replace(pattern, replacement);
  }
  s = s.normalize('NFD').replace(/\p{M}/gu, '');
  s = s.replace(/\b\d{1,2}\s?[:h]\s?\d{2}\b/g, ` ${CLOCK} `);
  s = s.replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2');
  return s;
}

/**
 * The words of `text`, with numbers read. `isUnit` names the unit words of the locale (an article
 * such as "uma" is a number only right before one).
 */
export function tokenize(
  text: string,
  locale: SpeechLocale,
  isUnit: (word: string | undefined) => boolean,
): Tokenized {
  const questionMark = /[?¿]/.test(text);
  const normalized = normalizeText(text, locale);
  const raw = normalized.match(/§[a-z]+|\d+(?:[.,]\d+)*|[a-z]+/g) ?? [];
  const joined = replacePhrases(raw, PHRASES[locale]);
  const read = readNumbers(joined, locale, isUnit);
  const tokens = locale === 'pt-BR' ? formulaMishearing(read.tokens, isUnit) : read.tokens;
  const unreadJustDid =
    locale === 'pt-BR' &&
    joined.some(
      (word, i) =>
        JUST_DID_VERB.test(word) && joined[i + 1] === 'de' && INFINITIVE.test(joined[i + 2] ?? ''),
    );
  return {
    tokens,
    words: tokens.map((token) => token.text),
    questionMark,
    invalidNumber: read.invalid,
    unreadJustDid,
  };
}

const isNumber = (token: Token | undefined) => token?.value !== undefined;

/** The pt-BR bottle words a bottle amount follows ("mamadeira de 60"). */
const PT_BOTTLE = new Set(['mamadeira', 'mamadeirinha']);

/**
 * A pt-BR mishearing of a formula bottle by the iPhone's recogniser (docs/design/49b section 3c), read as what was said
 * only in its one position, after the numbers are read, so every strict rule still applies to the result: "de forma"
 * as the last two words, right after a bottle amount ("mamadeira de 60 ml de forma"), is "de fórmula"; "de forma"
 * anywhere else ("de forma nenhuma", "de forma errada") stays as it is. ("madeira de" + a number is read by tap and
 * speak only: voice/tapParser.ts `tapHeard`.)
 */
function formulaMishearing(
  tokens: readonly Token[],
  isUnit: (word: string | undefined) => boolean,
): Token[] {
  const out = [...tokens];
  const last = out.length - 1;
  if (out[last]?.text !== 'forma' || out[last - 1]?.text !== 'de') return out;
  // Before "de forma": the amount, with or without its unit, right after "mamadeira de".
  const amountAt = isUnit(out[last - 2]?.text) && !isNumber(out[last - 2]) ? last - 3 : last - 2;
  const afterBottle =
    out[amountAt - 1]?.text === 'de' && PT_BOTTLE.has(out[amountAt - 2]?.text ?? '');
  if (!isNumber(out[amountAt]) || !afterBottle) return out;
  out[last] = { text: FORMULA };
  return out;
}
