import { describe, expect, it } from 'vitest';
import type { SpeechLocale } from '../numberWords';
import { PHRASE_INTENTS } from './phraseIntents';
import { holdsHardRefusal, lockedClassOf, phraseFormProblem, phraseKey } from './phraseWords';

/* The phrase rule (S2), the key, and the locked words (S3) of docs/design/53-voice-synonym-catalog.md. */

describe('phraseKey', () => {
  it.each([
    ['fralda de caca', 'fralda de caca'],
    ['mamá de {amount}', 'mama de #'],
    ['quando foi a última mamá', 'quando foi a ultima mama'],
    ['Dormiu  no Berço', 'dormiu no berco'],
    // NFD input is composed first, so both spellings give one key.
    ['mamá de {amount}', 'mama de #'],
    ['coração', 'coracao'],
  ])('%s -> %s', (phrase, key) => {
    expect(phraseKey(phrase)).toBe(key);
  });
});

describe('phraseFormProblem (S2)', () => {
  const diaper = PHRASE_INTENTS.diaper;
  const bottle = PHRASE_INTENTS.bottle;

  it.each([
    ['fralda de caca', 'pt-BR', diaper, null],
    ['tetê no esquerdo', 'pt-BR', PHRASE_INTENTS.nursing_start, null],
    ['mamá de {amount}', 'pt-BR', bottle, null],
    ['mamá de {amount} de fórmula', 'pt-BR', bottle, null],
    ['stinky diaper', 'en', diaper, null],
    ['baba of {amount}', 'en', bottle, null],
    // Case, spacing, characters of another language, digits, punctuation, look-alikes, NFD.
    ['Fralda de caca', 'pt-BR', diaper, 'phrase_form'],
    ['fralda  de caca', 'pt-BR', diaper, 'phrase_form'],
    [' fralda de caca', 'pt-BR', diaper, 'phrase_form'],
    ['fralda de caca ', 'pt-BR', diaper, 'phrase_form'],
    ['fralda de cacá', 'en', diaper, 'phrase_form'],
    ['fralda de 2', 'pt-BR', diaper, 'phrase_form'],
    ['fralda de caca!', 'pt-BR', diaper, 'phrase_form'],
    ["she's out", 'en', PHRASE_INTENTS.sleep_start, 'phrase_form'],
    // A contraction typed without its apostrophe would hide "not" / "is" from the parser.
    ['she didn t sleep', 'en', PHRASE_INTENTS.sleep_start, 'phrase_form'],
    ['she s out', 'en', PHRASE_INTENTS.sleep_start, 'phrase_form'],
    ['we ll nap', 'en', PHRASE_INTENTS.sleep_start, 'phrase_form'],
    ['a nap', 'en', PHRASE_INTENTS.sleep_start, null],
    ['fralda de cаca', 'pt-BR', diaper, 'phrase_form'],
    ['fralda de caça', 'pt-BR', diaper, 'phrase_form'],
    ['fralda​de caca', 'pt-BR', diaper, 'phrase_form'],
    ['', 'pt-BR', diaper, 'phrase_form'],
    ['ñ', 'pt-BR', diaper, 'phrase_form'],
    // Lengths: 8 words, 60 characters.
    ['um dois tres quatro cinco seis sete oito', 'pt-BR', diaper, null],
    ['a b c e f g h i j', 'en', diaper, 'phrase_length'],
    [`fralda ${'x'.repeat(54)}`, 'pt-BR', diaper, 'phrase_length'],
    // The slot: required for a bottle, only there, once, never alone.
    ['mamá', 'pt-BR', bottle, 'amount_slot'],
    ['fralda de {amount}', 'pt-BR', diaper, 'amount_slot'],
    ['mamá de {amount} {amount}', 'pt-BR', bottle, 'amount_slot'],
    ['{amount}', 'pt-BR', bottle, 'amount_slot'],
    ['mamá de {quantia}', 'pt-BR', bottle, 'phrase_form'],
  ] as const)('%j (%s)', (phrase, locale, spec, code) => {
    expect(phraseFormProblem(phrase, locale, spec)).toBe(code);
  });
});

describe('lockedClassOf (S3)', () => {
  it.each([
    // Medicines and doses, of the lexicon, the strict list, dose verbs and their context.
    ['pt-BR', 'remédio da tarde', true, 'medicine'],
    ['pt-BR', 'dipirona', true, 'medicine'],
    ['pt-BR', 'pomadinha', true, 'medicine'],
    ['pt-BR', 'dei a mamá', true, 'medicine'],
    ['pt-BR', 'tomou a mamá', true, 'medicine'],
    ['pt-BR', 'febre alta', false, 'medicine'],
    ['en', 'gave the baba', true, 'medicine'],
    ['en', 'calpol', true, 'medicine'],
    // Negation, delete, undo.
    ['pt-BR', 'nem nanou', true, 'negation'],
    ['en', 'never pooped', true, 'negation'],
    ['pt-BR', 'apaga a fralda', true, 'delete'],
    ['en', 'erase the poop', true, 'delete'],
    ['pt-BR', 'desfaz a mamá', true, 'undo'],
    ['en', 'undo the baba', true, 'undo'],
    ['en', 'scratch the baba', true, 'undo'],
    // Wake spellings, ask forms, request verbs.
    ['pt-BR', 'lotes de fralda', true, 'wake'],
    ['pt-BR', 'lótis nanou', true, 'wake'],
    ['pt-BR', 'anota a caca', true, 'wake'],
    ['pt-BR', 'marcar a mamá', true, 'wake'],
    ['en', 'lottie is out', true, 'wake'],
    ['en', 'lot ease nap', true, 'wake'],
    ['en', 'log the baba', true, 'wake'],
    // Yes / no of the spoken confirmation, session controls.
    ['pt-BR', 'sim nanou', true, 'confirm'],
    ['pt-BR', 'pode nanar', true, 'confirm'],
    ['en', 'yeah conked out', true, 'confirm'],
    ['pt-BR', 'para de escutar a mamá', true, 'session'],
    ['en', 'stop listening now', true, 'session'],
    ['en', 'listening to the baba', true, 'session'],
    // Other days and reports.
    ['pt-BR', 'nanou de noite', true, 'report'],
    ['pt-BR', 'boa noite', true, 'report'],
    ['pt-BR', 'marcou a caca', true, 'report'],
    ['pt-BR', 'pausou a mamá', true, 'report'],
    ['en', 'conked out yesterday', true, 'report'],
    ['en', 'going to conk out', true, 'report'],
    ['en', 'is she still out', false, 'report'],
    // Time units, number words, unit words outside the slot.
    ['pt-BR', 'nanou uma vez', true, 'time'],
    ['en', 'nap time', true, 'time'],
    ['pt-BR', 'duas mamás', true, 'number'],
    ['pt-BR', 'mamá de cem', true, 'number'],
    ['en', 'baba of twenty', true, 'number'],
    ['pt-BR', 'mamá em ml', true, 'unit'],
    ['pt-BR', 'mamá de {amount} ml', true, null],
    ['pt-BR', 'mamá de {amount} onças', true, null],
    ['pt-BR', 'mamá de {amount} de ml', true, 'unit'],
    ['en', 'ounces of baba {amount}', true, 'unit'],
    // Question words: only for a write.
    ['pt-BR', 'quando nanou', true, 'question'],
    ['pt-BR', 'quando nanou', false, null],
    ['pt-BR', 'ela já nanou', true, 'question'],
    ['pt-BR', 'o que nanou', true, 'question'],
    ['pt-BR', 'como nanou', true, 'question'],
    ['en', 'did she conk out', true, 'question'],
    ['en', 'ok did she conk out', true, 'question'],
    ['en', 'conked out yet', true, 'question'],
    ['en', 'what about the poop', false, null],
    // Articles stay words: "uma", "um", "a", "one" are numbers only before a unit (which is locked).
    ['pt-BR', 'uma mamá de {amount}', true, null],
    ['pt-BR', 'fez um cocozão', true, null],
    ['en', 'a baba of {amount}', true, null],
    ['en', 'one stinky diaper', true, null],
    ['pt-BR', 'fralda de caca', true, null],
    ['en', 'stinky diaper', true, null],
  ] as const)('%s "%s" (writes: %s) -> %s', (locale, phrase, writes, expected) => {
    expect(lockedClassOf(phrase, locale as SpeechLocale, writes)).toBe(expected);
  });
});

describe('holdsHardRefusal', () => {
  it.each([
    ['pt-BR', ['dei', 'o', 'remedio'], true],
    ['pt-BR', ['nao', 'nanou'], true],
    ['pt-BR', ['apaga'], true],
    ['pt-BR', ['desfazer'], true],
    ['en', ['tylenol'], true],
    ['en', ['cancel'], true],
    ['pt-BR', ['fralda', 'de', 'caca'], false],
    ['en', ['stinky', 'diaper'], false],
  ] as const)('%s %j -> %s', (locale, words, hard) => {
    expect(holdsHardRefusal(words, locale)).toBe(hard);
  });
});
