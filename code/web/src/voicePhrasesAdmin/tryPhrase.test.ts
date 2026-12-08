import { describe, expect, it } from 'vitest';
import { checkDraftInBrowser } from './browserCheck';
import { wakeTier, type TierReason, type WakePlan } from '../handsFree/wakeRules';
import type { HandsFreeCommand } from '../voice/commandParser';
import { tryPhrase, wakeAskReasons, type TryInput } from './tryPhrase';
import type { DraftEntry } from './voicePhrasesApi';

const entry = (
  over: Partial<DraftEntry> & Pick<DraftEntry, 'id' | 'language' | 'phrase' | 'intent'>,
): DraftEntry => ({
  slots: {},
  trusted: false,
  version: 1,
  createdAt: '2026-12-08T12:00:00.000Z',
  updatedAt: '2026-12-08T12:00:00.000Z',
  state: 'published',
  ...over,
});

const DRAFT = [
  entry({
    id: 'dirty',
    language: 'pt-BR',
    phrase: 'fralda de caca',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
  }),
  entry({
    id: 'ton',
    language: 'en',
    phrase: 'stinky nappy',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
    trusted: true,
  }),
];
const check = checkDraftInBrowser('sha', DRAFT, { 'pt-BR': 'missing', en: 'missing' });

const run = (over: Partial<TryInput> & Pick<TryInput, 'text'>) =>
  tryPhrase({
    language: 'pt-BR',
    mode: 'wake',
    units: 'metric',
    phrases: check.applied[over.language ?? 'pt-BR'],
    ...over,
  });

describe('try this phrase', () => {
  it('has the sample draft kept', () => {
    expect(check.ok).toBe(true);
  });

  it('reads a built-in command with the built-in parser', () => {
    const result = run({ text: 'lotties fralda de xixi' });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind === 'writes' || result.outcome.kind === 'asks').toBe(true);
  });

  it('reads a draft phrase after the wake word, and an untrusted one asks first', () => {
    const result = run({ text: 'lotties fralda de caca' });
    expect(result.phrase?.id).toBe('dirty');
    expect(result.outcome).toMatchObject({
      kind: 'asks',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
    expect(result.outcome.kind === 'asks' && result.outcome.reasons).toContain('added_phrase');
  });

  it('leaves an untrusted phrase that logs to the built-in refusal in tap and speak', () => {
    const result = run({ text: 'fralda de caca', mode: 'tap' });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind).toBe('refuses');
  });

  it('writes a trusted phrase in tap and speak', () => {
    const result = run({ text: 'stinky nappy', language: 'en', mode: 'tap' });
    expect(result.phrase?.id).toBe('ton');
    expect(result.outcome).toMatchObject({
      kind: 'writes',
      command: { kind: 'diaper', diaper: 'dirty' },
    });
  });

  it('without the draft, the same words are refused', () => {
    const result = run({ text: 'lotties fralda de caca', phrases: null });
    expect(result.phrase).toBeNull();
    expect(result.outcome.kind).toBe('refuses');
  });

  it('answers a question and refuses a medicine whatever the list holds', () => {
    expect(run({ text: 'lotties quando foi a última mamada' }).outcome.kind).toBe('answers');
    expect(run({ text: 'lotties dei o remédio de febre' }).outcome).toMatchObject({
      kind: 'refuses',
    });
  });

  it('asks before a large bottle after the wake word', () => {
    const result = run({ text: 'lotties mamadeira de 400', units: 'metric' });
    expect(result.outcome).toMatchObject({ kind: 'asks', reasons: ['large_bottle'] });
  });
});

/*
 * The try box's ask reasons copy `wakeTier` (the wake mode's and the locked core's tier) without a log: this fails when
 * the two drift, over every reason the try box can show. The log-dependent reasons (`others_entry`, `noisy`,
 * `duplicate`, `always_ask`) are not the try box's.
 */
describe('wakeAskReasons and wakeTier', () => {
  const writeOf = (command: HandsFreeCommand): WakePlan['writes'][number] => {
    if (command.kind === 'undo') return { op: 'delete', id: 'x' } as WakePlan['writes'][number];
    const undoable =
      command.kind === 'bottle'
        ? 'bottle'
        : command.kind === 'log_medication'
          ? 'medication'
          : 'diaper';
    const payload = command.kind === 'bottle' ? { amount_ml: command.amountMl } : {};
    return {
      op: 'create',
      typeId: 't',
      startedAt: '2026-12-08T12:00:00.000Z',
      endedAt: null,
      payload,
      undoable,
    } as WakePlan['writes'][number];
  };
  const tierReasons = (
    command: HandsFreeCommand,
    signals: Parameters<typeof wakeAskReasons>[1],
  ) => {
    const plan = {
      outcome: { code: 'ok' },
      writes: [writeOf(command)],
      remember: null,
    } as unknown as WakePlan;
    const tier = wakeTier(
      plan,
      { baby: undefined as never, events: [] },
      { noisy: false, ...signals },
    );
    return tier.tier === 'B' ? [...tier.reasons].sort() : [];
  };
  const commands: HandsFreeCommand[] = [
    { kind: 'diaper', diaper: 'wet' },
    { kind: 'undo' } as HandsFreeCommand,
    { kind: 'log_medication' } as HandsFreeCommand,
    ...[1, 20, 21, 120, 300, 301, 500].map((amountMl): HandsFreeCommand => ({
      kind: 'bottle',
      amountMl,
      content: null,
    })),
  ];
  const flags = [false, true];
  const seen = new Set<TierReason>();

  for (const command of commands)
    for (const amountsAgree of flags)
      for (const statement of flags)
        for (const loose of flags)
          for (const added of flags) {
            const signals = {
              amountsAgree,
              statement,
              loose,
              ...(added ? { addedPhrase: true as const } : {}),
            };
            it(`agrees on ${JSON.stringify(command)} ${JSON.stringify(signals)}`, () => {
              const mine = [...wakeAskReasons(command, signals)].sort();
              mine.forEach((reason) => seen.add(reason));
              expect(mine).toEqual(tierReasons(command, signals));
            });
          }

  it('covered every reason the try box can show', () => {
    expect([...seen].sort()).toEqual(
      [
        'added_phrase',
        'amounts_disagree',
        'heard_loosely',
        'large_bottle',
        'may_be_question',
        'medication',
        'small_bottle',
        'undo',
      ].sort(),
    );
  });
});
