import corpusEn from '../../handsFree/adversarialCorpus.en.json';
import corpus from '../../handsFree/adversarialCorpus.json';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { stripWakeForm } from '../../handsFree/wakeParser';
import type { SpeechLocale } from '../numberWords';
import type { Tokenized } from '../tokens';
import { heardKey, tokenizedForMatch } from './phraseMatch';

/*
 * S5 (docs/design/53-voice-synonym-catalog.md section 4.1): no phrase may match a sentence of the adversarial corpora
 * (handsFree/adversarialCorpus.json, adversarialCorpus.en.json: TV, talk about the app, reports, medicines... that must
 * never write), as said or after its wake form is stripped. The corpora are built into the app, so each phone checks
 * this with its own copy. Sentences are indexed by `heardKey` (numbers as `#`); a phrase is refused when it matches one
 * of the sentences under its key exactly (phraseMatch.ts `matchTokens`), question mark or not. Pure, built once.
 */

export interface CorpusSentence {
  id: string;
  /** What the phrase is compared with: the sentence, or what follows its wake form. */
  text: string;
  tokens: Tokenized;
}

/** The corpus sentences of a language, as the files hold them. */
export function corpusSentences(locale: SpeechLocale): { id: string; text: string }[] {
  if (locale === 'en') {
    const english = Object.entries(corpusEn.groups).flatMap(([group, texts]) =>
      texts.map((text, i) => ({ id: `${group}-${String(i + 1).padStart(2, '0')}`, text })),
    );
    const fromMain = corpus.cases.filter((c) => c.locale === 'en');
    return [...fromMain.map(({ id, text }) => ({ id, text })), ...english];
  }
  return corpus.cases.filter((c) => c.locale === locale).map(({ id, text }) => ({ id, text }));
}

const INDEX = new Map<SpeechLocale, ReadonlyMap<string, readonly CorpusSentence[]>>();

function build(locale: SpeechLocale): ReadonlyMap<string, readonly CorpusSentence[]> {
  const wake = committedWakeWords(locale).wake;
  const index = new Map<string, CorpusSentence[]>();
  for (const { id, text } of corpusSentences(locale)) {
    const rest = stripWakeForm(text, locale, wake).rest;
    for (const said of new Set([text, rest])) {
      const tokens = tokenizedForMatch(said, locale);
      const key = heardKey(tokens, locale);
      const list = index.get(key) ?? [];
      list.push({ id, text: said, tokens });
      index.set(key, list);
    }
  }
  return index;
}

/** The corpus sentences (and their rests after the wake form) whose key is `matchKey`. */
export function corpusUnderKey(locale: SpeechLocale, matchKey: string): readonly CorpusSentence[] {
  let index = INDEX.get(locale);
  if (!index) {
    index = build(locale);
    INDEX.set(locale, index);
  }
  return index.get(matchKey) ?? [];
}
