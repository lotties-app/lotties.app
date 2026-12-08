import { commandGrammarPhrases, UNK } from '../handsFree/commandGrammar';
import { WAKE_CONFIGS } from '../handsFree/wakeConfig';
import type { HandsFreeCommand } from '../voice/commandParser';
import { numberTableWords } from '../voice/numberWords';
import {
  PHRASE_INTENTS,
  phraseCommand,
  phraseIntentOf,
  type PhraseIntent,
  type SlotValue,
} from '../voice/phrases/phraseIntents';
import { AMOUNT_SLOT } from '../voice/phrases/phraseWords';
import { tryPhrase } from './tryPhrase';
import type { PhraseLanguage } from './voicePhrasesApi';

/*
 * The built-in phrases the admin screen shows as a read-only reference (docs/design/53-voice-synonym-catalog.md
 * section 6). Source: the wake mode's command grammar (`commandGrammarPhrases`, the phrases the phones' recogniser is
 * given, handsFree/commandGrammar.ts), each read by this build's parser (`tryPhrase`, after the wake word, metric, no
 * draft phrases). Only phrases the parser reads as a command an admin may map a phrase to (`PHRASE_INTENTS`) are kept,
 * grouped by that command and its fixed values. The grammar spells every bottle amount (about 1,500 phrases per
 * language), so a bottle phrase is shown once with its amount as `{amount}`. Computed in the browser from the bundled
 * code: never sent, stored or published. Pure.
 */

export interface BuiltInGroup {
  /** `intent` plus its slot values, unique per language. */
  key: string;
  intent: PhraseIntent;
  slots: Readonly<Record<string, SlotValue>>;
  /** The phrases, in the grammar's order; a bottle amount is `{amount}`. */
  phrases: string[];
}

const stripAccents = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '');

const CONNECTORS: Readonly<Record<PhraseLanguage, string>> = { 'pt-BR': 'e', en: 'and' };

/**
 * The phrase with its last spelled number replaced by `{amount}` ("mamadeira de cento e vinte ml" -> "mamadeira de
 * {amount} ml"), or the phrase itself when it has no number word.
 */
export function withAmountSlot(phrase: string, language: PhraseLanguage): string {
  const numbers = new Set(numberTableWords(language));
  const words = phrase.split(' ');
  const isNumber = (at: number) => numbers.has(stripAccents(words[at] ?? ''));
  let end = words.length - 1;
  while (end >= 0 && !isNumber(end)) end -= 1;
  if (end < 0) return phrase;
  let start = end;
  // A connector joins two parts of one number ("cento e vinte", "one hundred and twenty").
  while (start > 0) {
    if (isNumber(start - 1)) start -= 1;
    else if (words[start - 1] === CONNECTORS[language] && isNumber(start - 2)) start -= 2;
    else break;
  }
  return [...words.slice(0, start), AMOUNT_SLOT, ...words.slice(end + 1)].join(' ');
}

/** The command the parser reads in `phrase` after the wake word, or null when it refuses or controls the session. */
export function builtInReading(phrase: string, language: PhraseLanguage): HandsFreeCommand | null {
  const { outcome } = tryPhrase({
    text: phrase,
    language,
    mode: 'wake',
    units: 'metric',
    phrases: null,
  });
  return 'command' in outcome ? outcome.command : null;
}

/** The intent and slot values a command gives, when an admin phrase could give exactly that command. */
export function intentOfCommand(
  command: HandsFreeCommand,
): { intent: PhraseIntent; slots: Record<string, SlotValue> } | null {
  const intent = phraseIntentOf(command.kind);
  if (intent === null) return null;
  const fields = command as unknown as Record<string, unknown>;
  const slots = Object.fromEntries(
    Object.keys(PHRASE_INTENTS[intent].slots).map((name) => [
      name,
      (fields[name] ?? null) as SlotValue,
    ]),
  );
  const amountMl = command.kind === 'bottle' ? command.amountMl : 0;
  const same = JSON.stringify(phraseCommand(intent, slots, amountMl)) === JSON.stringify(command);
  return same ? { intent, slots } : null;
}

export const groupKey = (intent: string, slots: Readonly<Record<string, SlotValue>>) =>
  [intent, ...Object.keys(slots).map((name) => `${name}=${slots[name] ?? ''}`)].join('|');

/** A sample amount for reading an `{amount}` form: in range in ml and in ounces. */
export const SAMPLE_AMOUNT: Readonly<Record<PhraseLanguage, string>> = {
  'pt-BR': 'quatro',
  en: 'four',
};

/** The form with its `{amount}` (if any) said as the sample amount. */
export const sampled = (form: string, language: PhraseLanguage) =>
  form.replace(AMOUNT_SLOT, SAMPLE_AMOUNT[language]);

/** The grammar's phrases of a language as shown: bottle amounts as `{amount}`, each form once, first-seen order. */
function shownForms(language: PhraseLanguage): string[] {
  const forms = new Map<string, string[]>();
  for (const phrase of commandGrammarPhrases(WAKE_CONFIGS[language])) {
    if (phrase === UNK) continue;
    const form = withAmountSlot(phrase, language);
    forms.set(form, [...(forms.get(form) ?? []), phrase]);
  }
  const shown: string[] = [];
  for (const [form, phrases] of forms) {
    if (form === phrases[0]) {
      shown.push(form);
      continue;
    }
    // Templated only when the parser reads a bottle in it with a sample amount; any other phrase with a number word
    // ("uma mamadeira" asks for the amount) is shown as is, and dropped below unless it reads as a command.
    if (builtInReading(sampled(form, language), language)?.kind === 'bottle') shown.push(form);
    else shown.push(...phrases);
  }
  return shown;
}

function computeBuiltIns(language: PhraseLanguage): BuiltInGroup[] {
  const groups = new Map<string, BuiltInGroup>();
  for (const form of shownForms(language)) {
    const command = builtInReading(sampled(form, language), language);
    const mapped = command && intentOfCommand(command);
    if (!mapped) continue;
    const key = groupKey(mapped.intent, mapped.slots);
    const group = groups.get(key) ?? { key, ...mapped, phrases: [] };
    group.phrases.push(form);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

const INTENT_ORDER = Object.keys(PHRASE_INTENTS);

/** The registry's order of intents, then each slot's order of choices. */
function rank(group: BuiltInGroup): number {
  const choices = Object.entries(PHRASE_INTENTS[group.intent].slots).reduce(
    (total, [name, values]) => total * 10 + values.indexOf(group.slots[name] ?? null),
    0,
  );
  return INTENT_ORDER.indexOf(group.intent) * 1000 + choices;
}

const cache = new Map<PhraseLanguage, BuiltInGroup[]>();

/** The built-in phrases of a language grouped by command (computed once per language). */
export function builtInPhrases(language: PhraseLanguage): BuiltInGroup[] {
  const known = cache.get(language);
  if (known) return known;
  const groups = computeBuiltIns(language);
  cache.set(language, groups);
  return groups;
}

/** Text as the search compares it: no accents, lower case, single spaces. */
const searchable = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/** Whether `text` holds the search `query`, accents and case aside (an empty query matches everything). */
export function matchesSearch(text: string, query: string): boolean {
  return searchable(text).includes(searchable(query));
}
