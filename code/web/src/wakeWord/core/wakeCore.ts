import { commandGrammar, UNK } from '../../handsFree/commandGrammar';
import type { HandsFreeOutcome } from '../../handsFree/handsFreeRules';
import {
  contextFromSlice,
  PLANNING_SLICE_VERSION,
  type PlanningSlice,
} from '../../handsFree/planningSlice';
import {
  isWakeLanguage,
  WAKE_CONFIGS,
  WAKE_MODELS,
  type WakeLanguage,
} from '../../handsFree/wakeConfig';
import {
  ACCOUNT_KEY,
  CONFIRM_WITHIN_MS,
  doseRevision,
  planTarget,
  projectQueue,
  queuedCommandOf,
  queuedUndoTarget,
  queueEntryOf,
  snapshotPhrasesOf,
  toldOf,
  wakeQueueFileOf,
  wakeSnapshotOf,
  type WakeQueueEntry,
  type WakeSnapshotFile,
  type WakeSnapshotPhrases,
} from '../../handsFree/wakeQueue';
import {
  parseConfirmation,
  planOnSlice,
  samePlan,
  spokenMoment,
  TIER_REASONS,
  understandWake,
  wakeTier,
  type TierReason,
  type WakePlan,
  type WakeRefusal,
} from '../../handsFree/wakeRules';
import {
  askSpeech,
  controlSpeech,
  coreSpeech,
  endsWithConfirmWord,
  infoSpeech,
  loggedSpeech,
  namesWakeWord,
  refusedSpeech,
  safeRefusal,
  twinAskSpeech,
  type HostRefusal,
  type SpeechContext,
  type SpeechWords,
} from '../wakeSpeech';
import { activityLabel, activityTexts } from '../liveActivityText';
import { PHRASE_FORMAT, PHRASE_SCHEMA } from '../../voice/phrases/phraseFormat';
import { applyPhrases } from '../../voice/phrases/phraseGate';
import { withPhraseGrammar } from '../../voice/phrases/phraseGrammar';
import type { AppliedPhrases } from '../../voice/phrases/phraseReading';
import {
  CORE_VERSION,
  QUEUE_FORMAT_VERSION,
  SNAPSHOT_FORMAT_VERSION,
  type CoreConfirmation,
  type CoreDecision,
  type CorePending,
  type CoreResult,
  type CoreSelfCheck,
  type CoreVersion,
  type CoreWakeData,
  type Lang,
} from './coreContract';
import { coreBundleId } from './coreBundle';
import { coreSpeechText } from './coreSpeechText';

/*
 * The wake word core of the iPhone (docs/design/51-wake-word.md section 17, D1 to D3 and 17.3.3): the same rules the
 * Android host uses (handsFree/wakeRules.ts, wakeQueue.ts, planningSlice.ts) decide every command heard by Vosk, on the
 * snapshot the page wrote plus the commands still in the native queue, and say what to answer. It keeps no state, reads
 * no clock (the input carries it), uses no Intl, DOM or host object, and never writes an event: native appends the
 * parsed command to its queue and the page's runner writes it later (handsFreeRunner.ts `drainWakeEntry`).
 */

/** An answer from a snapshot older than this ends with "as far as this phone knows" (D7). */
export const STALE_SNAPSHOT_MS = 15 * 60_000;

/** Not valid input: `call` answers `bad_input`. */
class BadInput extends Error {}

type Loose = Record<string, unknown>;
const isRecord = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function need(condition: boolean): asserts condition {
  if (!condition) throw new BadInput();
}

function langOf(value: unknown): Lang {
  need(isWakeLanguage(value));
  return value as Lang;
}

function stringsOf(value: unknown): string[] {
  need(Array.isArray(value) && value.length <= 10 && value.every((s) => typeof s === 'string'));
  return value as string[];
}

function confidencesOf(value: unknown, length: number): (number | null)[] {
  need(Array.isArray(value) && value.length === length);
  need((value as unknown[]).every((c) => c === null || finite(c)));
  return value as (number | null)[];
}

const words = (language: WakeLanguage): SpeechWords => ({ language, text: coreSpeechText });

/* ---------- version, wakeData ---------- */

export function version(): CoreVersion {
  return {
    core: CORE_VERSION,
    snapshotFormat: SNAPSHOT_FORMAT_VERSION,
    queueFormat: QUEUE_FORMAT_VERSION,
    bundle: coreBundleId(),
  };
}

/* ---------- the voice phrases (docs/design/53-voice-synonym-catalog.md section 5.3) ---------- */

/**
 * The voice phrases of `language` the core may use: the snapshot's member, only when the page that wrote it was built
 * with this core (`bundle`, so its full check, rule T included, ran with this parser), checked again with the cheap
 * checks only (S1-S4, S6: the 2 s limit of `WakeCoreHost`). Null (the built-in parser alone) without a member, of
 * another build, or with no entry kept; a broken member is never a bad input.
 */
export function phrasesFor(
  member: WakeSnapshotPhrases | null | undefined,
  language: WakeLanguage,
): AppliedPhrases | null {
  if (!member || member.bundle !== coreBundleId()) return null;
  const entries = member.entries[language];
  if (!entries || entries.length === 0) return null;
  try {
    const applied = applyPhrases(
      {
        format: PHRASE_FORMAT,
        schema: PHRASE_SCHEMA,
        version: member.version,
        publishedAt: null,
        languages: { [language]: entries },
      },
      language,
      { checks: 'cheap' },
    );
    return applied.entries.length > 0 ? applied : null;
  } catch {
    return null;
  }
}

const lowerWords = (phrases: readonly string[]) =>
  phrases.map((phrase) => phrase.toLowerCase().normalize('NFC'));

/**
 * `phrases`: the snapshot's voice phrases member (native passes it at session start, design 53 section 5.3): their
 * grammar phrases become `commandGrammar.extra`. Absent, broken or of another build: the committed grammar alone, the
 * answer byte for byte the one without the feature.
 */
export function wakeData(language: Lang, phrases: unknown = undefined): CoreWakeData {
  const config = WAKE_CONFIGS[language];
  const model = WAKE_MODELS[language];
  const say = words(language);
  return {
    language,
    locale: language === 'pt-BR' ? 'pt-BR' : 'en-US',
    wake: {
      phrases: [...config.wake.phrases],
      distractors: [...config.garbage.distractors],
      unk: UNK,
      confidenceMin: config.wake.confidenceMin,
    },
    confirm: {
      yes: [...config.confirm.yes],
      no: [...config.confirm.no],
      listenMs: config.confirm.listenMs,
    },
    selfWake: [
      ...new Set(
        lowerWords([config.spokenWakeWord, ...config.recognized.spellings, ...config.wake.phrases]),
      ),
    ],
    timings: {
      commandStartWindowMs: config.wake.commandStartWindowMs,
      toneAfterSilenceMs: config.wake.toneAfterSilenceMs,
      afterToneWindowMs: config.wake.afterToneWindowMs,
      commandMaxMs: config.command.maxMs,
      pauseMinutes: config.session.pauseMinutes,
    },
    session: {
      limitChoicesHours: [...config.session.limitChoicesHours],
      allowUntilStopped: config.session.allowUntilStopped,
      stopBelowBatteryPercent: config.session.stopBelowBatteryPercent,
    },
    commandGrammar: withPhraseGrammar(
      commandGrammar(language),
      phrases === undefined ? null : phrasesFor(snapshotPhrasesOf(phrases), language),
    ),
    modelPin: { name: model.name, sha256: model.sha256, bytes: model.bytes },
    sentences: {
      notConfirmed: coreSpeech('notConfirmed', say),
      openApp: coreSpeech('openApp', say),
      checkInApp: coreSpeech('checkInApp', say),
      notLoggedNight: coreSpeech('notLoggedNight', say),
    },
    activity: activityTexts(say),
  };
}

/* ---------- sentences: never the wake word, never a confirm word ending a question ---------- */

/** A dose entry's `revision` member (design 51 section 18.7): the prescription and medicine the plan copies; else none. */
function revisionOf(
  plan: Parameters<typeof doseRevision>[0],
  context: Parameters<typeof doseRevision>[1],
): { revision?: string } {
  const revision = doseRevision(plan, context);
  return revision === null || revision === '' ? {} : { revision };
}

function safe(speech: string, language: WakeLanguage, asking: boolean): string | null {
  const config = WAKE_CONFIGS[language];
  if (namesWakeWord(speech, config)) return null;
  if (asking && endsWithConfirmWord(speech, config)) return null;
  return speech;
}

function refused(code: string, speech: string, language: WakeLanguage): CoreDecision {
  return {
    kind: 'refused',
    code,
    speech: safe(speech, language, false) ?? safeRefusal(words(language)),
  };
}

const openApp = (code: string, language: WakeLanguage): CoreDecision =>
  refused(code, coreSpeech('openApp', words(language)), language);

function refusalCode(outcome: WakeRefusal | { code: HostRefusal }): string {
  return outcome.code === 'not_understood' && 'reason' in outcome ? outcome.reason : outcome.code;
}

/* ---------- the files ---------- */

interface Files {
  snapshot: WakeSnapshotFile;
  /** Every readable entry of this account's queue file. */
  entries: WakeQueueEntry[];
}

/** The two files for this account, or the decision to answer when they cannot be used. */
function filesOf(
  accountKey: string,
  snapshotValue: unknown,
  queueValue: unknown,
  language: WakeLanguage,
): Files | CoreDecision {
  const snapshot = wakeSnapshotOf(snapshotValue);
  if (!snapshot || snapshot.accountKey !== accountKey) return openApp('no_snapshot', language);
  if (snapshot.blocked !== null) {
    const host: Record<typeof snapshot.blocked, HostRefusal> = {
      consent_required: 'consent_required',
      no_baby: 'noBaby',
      role_cannot_log: 'notReady',
    };
    const speech = refusedSpeech(
      { code: host[snapshot.blocked] },
      contextOf(snapshot, language, 0),
    );
    return refused(snapshot.blocked, speech, language);
  }
  if (queueValue === null) return { snapshot, entries: [] };
  const file = wakeQueueFileOf(queueValue);
  if (!file || file.accountKey !== accountKey) return openApp('queue_unreadable', language);
  const entries = file.entries
    .map(queueEntryOf)
    .filter((entry): entry is WakeQueueEntry => entry !== null && entry.account === accountKey);
  return { snapshot, entries };
}

const isDecision = (value: Files | CoreDecision): value is CoreDecision => 'kind' in value;

function contextOf(
  snapshot: WakeSnapshotFile,
  language: WakeLanguage,
  nowMs: number,
): SpeechContext {
  return {
    language,
    text: coreSpeechText,
    units: snapshot.slice?.units ?? 'metric',
    now: new Date(nowMs),
  };
}

/* ---------- decide ---------- */

function utteranceOf(value: unknown) {
  need(isRecord(value));
  need(typeof value.id === 'string' && UUID.test(value.id.toLowerCase()));
  need(finite(value.spokenAt));
  const alternatives = stringsOf(value.alternatives);
  return {
    id: (value.id as string).toLowerCase(),
    spokenAt: value.spokenAt as number,
    alternatives,
    confidences: confidencesOf(value.confidences, alternatives.length),
  };
}

/** The ids native handed to the page's drain and has not had acknowledged yet (design 51 D5); absent: none. */
function inFlightOf(input: Loose): string[] {
  if (!Object.hasOwn(input, 'inFlight') || input.inFlight === undefined) return [];
  const value = input.inFlight;
  need(Array.isArray(value) && value.length <= 100);
  need((value as unknown[]).every((id) => typeof id === 'string'));
  return (value as string[]).map((id) => id.toLowerCase());
}

function accountOf(value: unknown): string {
  need(typeof value === 'string' && ACCOUNT_KEY.test(value));
  return value as string;
}

/** The Live Activity's label of a plan's outcome (design 51 T11), as an optional member: absent when none fits. */
function labelOf(outcome: WakePlan['outcome'], context: SpeechContext): { label?: string } {
  const label = activityLabel(outcome, context);
  return label === null ? {} : { label };
}

/** The question for a tier B plan: the repeat's when `duplicate` is a reason, else the plan's. */
function question(plan: WakePlan, reasons: readonly TierReason[], context: SpeechContext) {
  const asked = reasons.includes('duplicate')
    ? twinAskSpeech(plan.outcome, context)
    : askSpeech(plan.outcome, context);
  return asked === null ? null : safe(asked, context.language, true);
}

export function decide(input: unknown): CoreDecision {
  need(isRecord(input));
  const language = langOf(input.language);
  need(finite(input.nowMs));
  const nowMs = input.nowMs as number;
  const accountKey = accountOf(input.accountKey);
  const utterance = utteranceOf(input.utterance);
  const inFlight = inFlightOf(input);
  need(Object.hasOwn(input, 'snapshot') && Object.hasOwn(input, 'queue'));
  if (utterance.alternatives.every((text) => text.trim() === '')) return { kind: 'ignored' };

  const files = filesOf(accountKey, input.snapshot, input.queue, language);
  if (isDecision(files)) return files;
  const { snapshot, entries } = files;
  const slice = snapshot.slice as PlanningSlice;
  const speech = contextOf(snapshot, language, nowMs);
  const moment = spokenMoment(utterance.spokenAt, nowMs);
  if (!moment) return refused('clock', refusedSpeech({ code: 'clock' }, speech), language);

  const projected = projectQueue(slice, entries);
  const context = contextFromSlice(projected, moment);
  const phrases = phrasesFor(snapshot.phrases, language);
  const understood = understandWake(
    { alternatives: utterance.alternatives, confidences: utterance.confidences },
    {
      locale: language,
      units: slice.units,
      events: context.events,
      types: context.types,
      ...(phrases ? { phrases } : {}),
    },
  );
  if (!understood.ok) {
    const { outcome } = understood;
    // Nothing but the wake word heard: say nothing (D7).
    if (outcome.code === 'not_understood' && outcome.reason === 'empty') return { kind: 'ignored' };
    return refused(refusalCode(outcome), refusedSpeech(outcome, speech), language);
  }
  if ('session' in understood) {
    const minutes = WAKE_CONFIGS[language].session.pauseMinutes;
    const said =
      understood.session === 'pause'
        ? coreSpeech('pauseUntilOpened', words(language), { minutes })
        : controlSpeech('stop', minutes, words(language));
    return {
      kind: 'control',
      control: understood.session,
      speech: safe(said, language, false) ?? safeRefusal(words(language)),
    };
  }

  const plan = planOnSlice(understood.command, projected, moment);
  if (plan.outcome.code === 'consent_required') {
    return refused(
      'consent_required',
      refusedSpeech({ code: 'consent_required' }, speech),
      language,
    );
  }
  const tier = wakeTier(plan, context, {
    noisy: false,
    amountsAgree: understood.amountsAgree,
    statement: understood.statement,
    checkTwins: true,
    confirmEveryWrite: snapshot.confirmEveryWrite,
    loose: understood.loose,
    // An untrusted voice phrase that writes always asks (design 53 section 2.5): `added_phrase` goes into `asked`.
    addedPhrase: understood.addedPhrase === true,
  });
  if (tier.tier === 'none' || plan.writes.length === 0) {
    const stale = nowMs - snapshot.writtenAt > STALE_SNAPSHOT_MS;
    // "As far as this phone knows" ends an old answer; a medicine reminder still ends with its notice (infoSpeech).
    const said = infoSpeech(
      plan.outcome,
      speech,
      stale ? coreSpeech('asOfPhone', words(language)) : null,
    );
    if (said === null) {
      return refused(plan.outcome.code, refusedSpeech(plan.outcome, speech), language);
    }
    const checked = safe(said, language, false);
    return checked === null
      ? refused(plan.outcome.code, safeRefusal(words(language)), language)
      : { kind: 'info', code: plan.outcome.code, speech: checked };
  }

  const undoQueued = queuedUndoTarget(plan, entries, slice, inFlight);
  if (tier.tier === 'B' || undoQueued !== null) {
    const reasons = tier.tier === 'B' ? tier.reasons : (['undo'] as TierReason[]);
    const asked = question(plan, reasons, speech);
    if (asked === null) return refused(plan.outcome.code, safeRefusal(words(language)), language);
    return {
      kind: 'ask',
      code: plan.outcome.code,
      speech: asked,
      pending: {
        v: 1,
        id: utterance.id,
        language,
        spokenAt: utterance.spokenAt,
        babyId: slice.baby.id,
        command: understood.command,
        plan,
        asked: reasons,
        undoQueued,
      },
      ...labelOf(plan.outcome, speech),
    };
  }

  const said = loggedSpeech(plan.outcome, speech);
  const checked = said === null ? null : safe(said, language, false);
  if (checked === null) return openApp(plan.outcome.code, language);
  return {
    kind: 'write',
    code: plan.outcome.code,
    apply: {
      op: 'append',
      entry: {
        id: utterance.id,
        account: accountKey,
        babyId: slice.baby.id,
        spokenAt: utterance.spokenAt,
        command: understood.command,
        tier: 'A',
        confirmedAt: null,
        preOutcome: (plan.outcome as HandsFreeOutcome).code,
        asked: [],
        target: planTarget(plan),
        told: toldOf(plan, context.events),
        ...revisionOf(plan, context),
      },
    },
    speech: checked,
    ...labelOf(plan.outcome, speech),
  };
}

/* ---------- confirmation, confirm ---------- */

export function confirmation(input: unknown): CoreConfirmation {
  need(isRecord(input));
  const language = langOf(input.language);
  const alternatives = stringsOf(input.alternatives);
  const confidences = confidencesOf(input.confidences, alternatives.length);
  return { answer: parseConfirmation({ alternatives, confidences }, WAKE_CONFIGS[language]) };
}

function pendingOf(value: unknown, language: Lang): CorePending {
  need(isRecord(value) && value.v === 1 && value.language === language);
  need(typeof value.id === 'string' && UUID.test(value.id));
  need(finite(value.spokenAt) && typeof value.babyId === 'string' && value.babyId !== '');
  const command = queuedCommandOf(value.command);
  need(command !== null);
  need(isRecord(value.plan) && Array.isArray(value.plan.writes) && isRecord(value.plan.outcome));
  need(
    Array.isArray(value.asked) &&
      value.asked.length > 0 &&
      value.asked.every((reason) => TIER_REASONS.includes(reason as TierReason)),
  );
  need(
    value.undoQueued === null ||
      (typeof value.undoQueued === 'string' && UUID.test(value.undoQueued)),
  );
  return value as unknown as CorePending;
}

export function confirm(input: unknown): CoreDecision {
  need(isRecord(input));
  const language = langOf(input.language);
  need(finite(input.nowMs));
  const nowMs = input.nowMs as number;
  const accountKey = accountOf(input.accountKey);
  const pending = pendingOf(input.pending, language);
  const inFlight = inFlightOf(input);
  need(Object.hasOwn(input, 'snapshot') && Object.hasOwn(input, 'queue'));

  const files = filesOf(accountKey, input.snapshot, input.queue, language);
  if (isDecision(files)) return files.kind === 'refused' ? files : openApp('no_snapshot', language);
  const { snapshot, entries } = files;
  const slice = snapshot.slice as PlanningSlice;
  const speech = contextOf(snapshot, language, nowMs);
  const changed = () => refused('changed', refusedSpeech({ code: 'changed' }, speech), language);
  // A "sim" comes within a minute of the command, as the queue reader requires (wakeQueue.ts `CONFIRM_WITHIN_MS`).
  if (nowMs < pending.spokenAt || nowMs > pending.spokenAt + CONFIRM_WITHIN_MS) {
    return refused('late', refusedSpeech({ code: 'changed' }, speech), language);
  }
  if (slice.baby.id !== pending.babyId) return changed();
  const moment = spokenMoment(pending.spokenAt, nowMs);
  if (!moment) return refused('clock', refusedSpeech({ code: 'clock' }, speech), language);

  const projected = projectQueue(slice, entries);
  const again = planOnSlice(pending.command, projected, moment);
  if (!samePlan(pending.plan, again) || again.writes.length === 0) return changed();
  const tier = wakeTier(again, contextFromSlice(projected, moment), {
    noisy: false,
    amountsAgree: true,
    checkTwins: true,
  });
  // A repeat that appeared since the question was not asked about: the "sim" does not cover it.
  if (
    tier.tier === 'B' &&
    tier.reasons.includes('duplicate') &&
    !pending.asked.includes('duplicate')
  ) {
    return changed();
  }
  const said = loggedSpeech(again.outcome, speech);
  const checked = said === null ? null : safe(said, language, false);
  if (checked === null) return openApp(again.outcome.code, language);

  const undoQueued = queuedUndoTarget(again, entries, slice, inFlight);
  if (pending.undoQueued !== null) {
    // What the undo would remove was written meanwhile, or the page's drain holds it now (it may be writing it): the
    // app shows it; nothing is queued or removed here.
    if (undoQueued !== pending.undoQueued) {
      return refused('drained', coreSpeech('checkInApp', words(language)), language);
    }
    return {
      kind: 'write',
      code: again.outcome.code,
      apply: { op: 'remove', id: undoQueued },
      speech: checked,
      ...labelOf(again.outcome, speech),
    };
  }
  if (undoQueued !== null) return changed();
  return {
    kind: 'write',
    code: again.outcome.code,
    apply: {
      op: 'append',
      entry: {
        id: pending.id,
        account: accountKey,
        babyId: slice.baby.id,
        spokenAt: pending.spokenAt,
        command: pending.command,
        tier: 'B',
        confirmedAt: nowMs,
        preOutcome: (again.outcome as HandsFreeOutcome).code,
        asked: [...pending.asked],
        target: planTarget(again),
        told: toldOf(again, projected.events),
        ...revisionOf(again, contextFromSlice(projected, moment)),
      },
    },
    speech: checked,
    ...labelOf(again.outcome, speech),
  };
}

/* ---------- selfCheck ---------- */

const CHECK_ID = '00000000-0000-4000-8000-000000000001';
const CHECK_KEY = 'aselfcheck0000000000000000000000000000000';
const CHECK_AT = Date.UTC(2026, 0, 15, 12, 0, 0);

/** A tiny snapshot: no entries, the built-in kinds the rules need are absent, so writes are refused predictably. */
function checkSnapshot(confirmEveryWrite: boolean): WakeSnapshotFile {
  return {
    format: 'lotties-wake-snapshot',
    version: 1,
    accountKey: CHECK_KEY,
    writtenAt: CHECK_AT,
    confirmEveryWrite,
    blocked: null,
    slice: {
      version: PLANNING_SLICE_VERSION,
      account: CHECK_KEY,
      baby: { id: 'baby-check', role: 'Owner', userId: 'user-check' },
      types: [],
      events: [],
      formulas: [],
      timeBottles: false,
      last: null,
      lastStored: null,
      units: 'metric',
      consentOk: true,
      medication: { medicines: [], medicinesValid: null, reminder: null },
    },
  };
}

/**
 * Fixed cases in both languages, run at every start on the phone (D3): the parser, the rules, the sentences, the clock
 * and the regular expressions behave here as in the browser. Codes only; a problem stops the session (`core_problem`).
 */
export function selfCheck(): CoreSelfCheck {
  const problems: string[] = [];
  const expect = (code: string, ok: () => boolean) => {
    try {
      if (!ok()) problems.push(code);
    } catch {
      problems.push(code);
    }
  };
  const decideIn = (language: Lang, text: string, confirmEveryWrite: boolean) =>
    decide({
      language,
      nowMs: CHECK_AT,
      accountKey: CHECK_KEY,
      utterance: { id: CHECK_ID, spokenAt: CHECK_AT, alternatives: [text], confidences: [null] },
      snapshot: JSON.parse(JSON.stringify(checkSnapshot(confirmEveryWrite))),
      queue: null,
    });
  expect(
    'regex_unicode',
    () => 'Ótimo à noite'.normalize('NFD').replace(/\p{M}/gu, '') === 'Otimo a noite',
  );
  expect('json', () => JSON.stringify(JSON.parse('{"a":[1,"é"]}')) === '{"a":[1,"é"]}');
  expect(
    'time',
    () => coreSpeechText.time(new Date(2026, 0, 2, 9, 5).toISOString(), 'en') === '09:05',
  );
  expect('number_pt', () => coreSpeechText.number(38.5, 'pt-BR', 1) === '38,5');
  expect(
    'plural_pt',
    () => coreSpeechText.t('wakeWord.speech.ml', { count: 1, lng: 'pt-BR' }) === '1 mililitro',
  );
  expect(
    'plural_en',
    () => coreSpeechText.t('wakeWord.speech.ml', { count: 2, lng: 'en' }) === '2 milliliters',
  );
  expect(
    'confirm_pt',
    () =>
      confirmation({ language: 'pt-BR', alternatives: ['sim'], confidences: [0.9] }).answer ===
      'yes',
  );
  expect(
    'confirm_en',
    () =>
      confirmation({ language: 'en', alternatives: ['no'], confidences: [0.9] }).answer === 'no',
  );
  // No diaper type in the check snapshot: the command is understood and refused by the rules, said in the language.
  expect('decide_pt', () => {
    const d = decideIn('pt-BR', 'fralda de xixi', false);
    return d.kind === 'refused' && d.code === 'not_available' && d.speech.startsWith('Não anotei');
  });
  expect('decide_en', () => {
    const d = decideIn('en', 'wet diaper', true);
    return (
      d.kind === 'refused' && d.code === 'not_available' && d.speech.startsWith("I didn't log it")
    );
  });
  expect('question_pt', () => decideIn('pt-BR', 'ela dormiu?', false).kind === 'refused');
  expect('control_en', () => {
    const d = decideIn('en', 'stop listening', false);
    return d.kind === 'control' && d.control === 'stop';
  });
  expect(
    'data',
    () =>
      wakeData('pt-BR').commandGrammar.phrases.includes(UNK) && wakeData('en').language === 'en',
  );
  return { ok: problems.length === 0, problems };
}

/* ---------- call ---------- */

const ENTRIES: Readonly<Record<string, (input: unknown) => unknown>> = {
  version: () => version(),
  selfCheck: () => selfCheck(),
  wakeData: (input) => {
    need(isRecord(input));
    return wakeData(
      langOf(input.language),
      Object.hasOwn(input, 'phrases') ? input.phrases : undefined,
    );
  },
  decide,
  confirmation,
  confirm,
};

const failure = (error: 'bad_input' | 'unknown_entry' | 'exception'): string =>
  JSON.stringify({ ok: false, error } satisfies CoreResult<never>);

/** The one entry point native calls: JSON text in, JSON text out, never a throw, never a message. */
export function call(name: string, input: string): string {
  try {
    if (typeof name !== 'string' || !Object.hasOwn(ENTRIES, name)) return failure('unknown_entry');
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      return failure('bad_input');
    }
    const value = ENTRIES[name](parsed);
    return JSON.stringify({ ok: true, value });
  } catch (error) {
    return failure(error instanceof BadInput ? 'bad_input' : 'exception');
  }
}
