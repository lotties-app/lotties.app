import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../../db/models';
import { contextFromSlice, planningSlice } from '../../handsFree/planningSlice';
import {
  drainCheck,
  projectQueue,
  queueEntryOf,
  snapshotPhrasesOf,
  WAKE_FILE_VERSION,
  WAKE_QUEUE_FORMAT,
  WAKE_SNAPSHOT_FORMAT,
  wakeSnapshotOf,
  type WakeSnapshotFile,
  type WakeSnapshotPhrases,
} from '../../handsFree/wakeQueue';
import { snapshotPhrasesFrom } from '../../handsFree/wakeSnapshot';
import { planOnSlice } from '../../handsFree/wakeRules';
import { ACCOUNT, BABY, context, MIN } from '../../test/handsFreeContexts';
import { phraseDoc } from '../../test/voicePhraseLists';
import { applyPhrases } from '../../voice/phrases/phraseGate';
import { coreBundleId } from './coreBundle';
import type { CoreDecision, CorePending, Lang } from './coreContract';
import { call, confirm, decide, phrasesFor, wakeData } from './wakeCore';

/*
 * The voice phrases on the locked iPhone (docs/design/53-voice-synonym-catalog.md section 5.3, task V7): the page writes
 * the entries it kept into the snapshot (`phrases`, with its core bundle id); the core reads them only when they are of
 * its own build, checks them again cheaply, parses with them (`decide`) and adds their grammar phrases to `wakeData`'s
 * `commandGrammar.extra`. Without phrases every answer is the one without the feature, byte for byte; a broken or foreign
 * member is ignored, never a bad input. A queued entry holds the parsed command, so a phrase removed or changed before
 * the drain never changes what is written.
 */

const NOW = new Date('2026-11-29T10:00:00');
let serial = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

let ids = 0;
const entry = (
  phrase: string,
  intent: string,
  slots: Record<string, unknown> = {},
  trusted = false,
) => ({ id: `p${(ids += 1)}`, phrase, intent, slots, trusted });

const PT_ENTRIES = [
  entry('fralda de caca', 'diaper', { diaper: 'dirty' }),
  entry('nanou', 'sleep_start', {}, true),
  entry('mamá de {amount}', 'bottle', { content: null }, true),
  entry('cadê a mamá', 'ask_last_feed'),
];
const EN_ENTRIES = [entry('stinky diaper', 'diaper', { diaper: 'dirty' })];

/** What the page writes: the entries its full check kept, with its bundle id. */
function member(version = 7, bundle = coreBundleId()): WakeSnapshotPhrases {
  const pt = applyPhrases({ ...phraseDoc('pt-BR', PT_ENTRIES), version }, 'pt-BR');
  const en = applyPhrases({ ...phraseDoc('en', EN_ENTRIES), version }, 'en');
  const made = snapshotPhrasesFrom([pt, en], bundle);
  if (!made) throw new Error('no phrase kept');
  return made;
}

function snapshot(
  patch: Partial<WakeSnapshotFile> & { phrases?: unknown } = {},
  events: BabyEvent[] = [],
): unknown {
  return JSON.parse(
    JSON.stringify({
      format: WAKE_SNAPSHOT_FORMAT,
      version: WAKE_FILE_VERSION,
      accountKey: ACCOUNT,
      writtenAt: NOW.getTime() - MIN,
      confirmEveryWrite: false,
      blocked: null,
      slice: planningSlice(context(NOW, events), { units: 'metric', consentOk: true }),
      ...patch,
    }),
  );
}

function say(
  text: string,
  snap: unknown,
  options: { language?: Lang; queue?: unknown; id?: string } = {},
): CoreDecision & { id: string; nowMs: number; spokenAt: number } {
  const spokenAt = NOW.getTime() + 1000;
  const nowMs = spokenAt + 1500;
  const id = options.id ?? nextId();
  const decision = decide({
    language: options.language ?? 'pt-BR',
    nowMs,
    accountKey: ACCOUNT,
    utterance: { id, spokenAt, alternatives: [text], confidences: [null] },
    snapshot: snap,
    queue: options.queue ?? null,
  });
  return { ...decision, id, nowMs, spokenAt };
}

const yes = (pending: CorePending, nowMs: number, snap: unknown, queue: unknown = null) =>
  confirm({
    language: pending.language,
    nowMs,
    accountKey: ACCOUNT,
    pending: JSON.parse(JSON.stringify(pending)) as CorePending,
    snapshot: snap,
    queue,
  });

/** The decision without what `say` adds (the utterance id and the clocks). */
const strip = (d: CoreDecision & { id?: string }) =>
  JSON.stringify(d, (key, value: unknown) =>
    key === 'id' || key === 'nowMs' || key === 'spokenAt' ? undefined : value,
  );

const SENTENCES = [
  'lótis, fralda de caca',
  'lótis, nanou',
  'lótis, mamá de 120',
  'lótis, cadê a mamá',
  'lótis, fralda de xixi',
  'lótis, mamadeira de 120 ml',
  'lótis, ela dormiu',
  'lótis, desfaz',
];

describe('the snapshot member (design 53 section 5.3)', () => {
  it('the page writes only the kept entries, as the document holds them, with its bundle', () => {
    const made = member();
    expect(made.version).toBe(7);
    expect(made.bundle).toBe(coreBundleId());
    expect(made.entries['pt-BR']).toEqual(PT_ENTRIES);
    expect(made.entries.en).toEqual(EN_ENTRIES);
    expect(snapshotPhrasesOf(JSON.parse(JSON.stringify(made)))).toEqual(made);
  });

  it('no kept entry, or version 0: no member at all', () => {
    const none = applyPhrases(phraseDoc('pt-BR', []), 'pt-BR');
    expect(snapshotPhrasesFrom([none, null], 'x')).toBeNull();
    const zero = applyPhrases({ ...phraseDoc('pt-BR', PT_ENTRIES), version: 0 }, 'pt-BR');
    expect(snapshotPhrasesFrom([zero], 'x')).toBeNull();
  });

  it('a list of an older version, read while the copy changed, is left out', () => {
    const old = applyPhrases({ ...phraseDoc('en', EN_ENTRIES), version: 6 }, 'en');
    const fresh = applyPhrases({ ...phraseDoc('pt-BR', PT_ENTRIES), version: 7 }, 'pt-BR');
    const made = snapshotPhrasesFrom([old, fresh], 'b');
    expect(made?.version).toBe(7);
    expect(Object.keys(made?.entries ?? {})).toEqual(['pt-BR']);
  });

  it.each([
    ['not an object', 'x'],
    ['version 0', { ...member(), version: 0 }],
    ['version text', { ...member(), version: '7' }],
    ['bad bundle', { ...member(), bundle: 'a b' }],
    ['extra member', { ...member(), more: 1 }],
    ['unknown language', { ...member(), entries: { fr: [] } }],
    ['entries not a list', { ...member(), entries: { 'pt-BR': {} } }],
    ['too many entries', { ...member(), entries: { 'pt-BR': new Array(201).fill(PT_ENTRIES[0]) } }],
  ])('a broken member (%s) is left out; the snapshot still reads', (_name, broken) => {
    expect(snapshotPhrasesOf(broken)).toBeNull();
    const read = wakeSnapshotOf(snapshot({ phrases: broken } as never));
    expect(read).not.toBeNull();
    expect(read).not.toHaveProperty('phrases');
    expect(read).toEqual(wakeSnapshotOf(snapshot()));
  });

  it('a blocked snapshot drops a member', () => {
    const read = wakeSnapshotOf(snapshot({ blocked: 'no_baby', slice: null, phrases: member() }));
    expect(read).toMatchObject({ blocked: 'no_baby', slice: null });
    expect(read).not.toHaveProperty('phrases');
  });
});

describe('decide with the snapshot phrases', () => {
  it('without a member, or with one of another build, every answer is the one without the feature', () => {
    for (const text of SENTENCES) {
      const id = nextId();
      const plain = strip(say(text, snapshot(), { id }));
      expect(strip(say(text, snapshot({ phrases: member(7, 'another-build') }), { id }))).toBe(
        plain,
      );
      expect(strip(say(text, snapshot({ phrases: { broken: true } } as never), { id }))).toBe(
        plain,
      );
    }
  });

  it('an untrusted phrase that writes asks, whatever the policy, and "sim" queues it with `added_phrase`', () => {
    const snap = snapshot({ phrases: member() });
    const before = say('lótis, fralda de caca', snapshot());
    expect(before.kind).toBe('refused');
    const d = say('lótis, fralda de caca', snap);
    if (d.kind !== 'ask') throw new Error(JSON.stringify(d));
    expect(d.code).toBe('diaper_logged');
    expect(d.pending.command).toEqual({ kind: 'diaper', diaper: 'dirty' });
    expect(d.pending.asked).toEqual(['added_phrase']);
    const c = yes(d.pending, d.nowMs + 3000, snap);
    if (c.kind !== 'write' || c.apply.op !== 'append') throw new Error(JSON.stringify(c));
    const e = c.apply.entry;
    expect(e).toMatchObject({ tier: 'B', asked: ['added_phrase'], confirmedAt: d.nowMs + 3000 });
    expect(queueEntryOf(JSON.parse(JSON.stringify(e)))).toEqual(e);
  });

  it('a trusted phrase follows the ordinary tiers: written at once with the policy off, asked with it on', () => {
    const d = say('lótis, mamá de 120', snapshot({ phrases: member() }));
    expect(d).toMatchObject({ kind: 'write', code: 'bottle_logged' });
    const on = say('lótis, mamá de 120', snapshot({ phrases: member(), confirmEveryWrite: true }));
    if (on.kind !== 'ask') throw new Error(on.kind);
    expect(on.pending.asked).toEqual(['always_ask']);
    // A past tense heard is still a possible question (computed on the words heard), trusted or not.
    const past = say('lótis, nanou', snapshot({ phrases: member() }));
    if (past.kind !== 'ask') throw new Error(past.kind);
    expect(past.code).toBe('sleep_started');
    expect(past.pending.asked).not.toContain('added_phrase');
  });

  it('the `{amount}` phrase reads the amount as the built-in bottle does', () => {
    const d = say('lótis, mamá de 120', snapshot({ phrases: member() }));
    if (d.kind !== 'write' || d.apply.op !== 'append') throw new Error(JSON.stringify(d));
    expect(d.apply.entry.command).toEqual({ kind: 'bottle', amountMl: 120, content: null });
    const small = say('lótis, mamá de 15', snapshot({ phrases: member() }));
    if (small.kind !== 'ask') throw new Error(small.kind);
    expect(small.pending.asked).toEqual(['small_bottle']);
  });

  it('a question phrase is answered at once', () => {
    const d = say('lótis, cadê a mamá', snapshot({ phrases: member() }));
    expect(d.kind).toBe('info');
  });

  it('only the session language reads its own entries', () => {
    const snap = snapshot({ phrases: member() });
    const pt = say('lótis, stinky diaper', snap);
    expect(pt.kind).toBe('refused');
    const en = say('lotties, stinky diaper', snap, { language: 'en' });
    expect(en.kind).toBe('ask');
  });

  it('the medicine, negation and undo refusals still come first', () => {
    const snap = snapshot({ phrases: member() });
    for (const text of ['lótis, não fralda de caca', 'lótis, desfaz', 'lótis, dipirona']) {
      expect(strip(say(text, snap))).toBe(strip(say(text, snapshot())));
    }
  });

  it('an entry that fails the cheap checks is dropped by the core, the others still read', () => {
    const made = member();
    const broken = {
      ...made,
      entries: {
        'pt-BR': [
          { ...PT_ENTRIES[0], intent: 'undo' },
          { ...PT_ENTRIES[1], phrase: 'Nanou!' },
          ...PT_ENTRIES.slice(2),
        ],
      },
    };
    const applied = phrasesFor(snapshotPhrasesOf(broken), 'pt-BR');
    expect(applied?.entries.map((e) => e.phrase)).toEqual(['mamá de {amount}', 'cadê a mamá']);
    expect(applied?.dropped.map((d) => d.code)).toEqual(['intent', expect.any(String)]);
    expect(say('lótis, fralda de caca', snapshot({ phrases: broken })).kind).toBe('refused');
  });

  it('the phrases decide within the core time limit (cheap checks, 200 entries)', () => {
    const many = Array.from({ length: 196 }, (_, i) =>
      entry(
        `fralda ${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefgh'[Math.floor(i / 26)]}xo`,
        'diaper',
        {
          diaper: 'wet',
        },
      ),
    );
    const full = {
      version: 9,
      bundle: coreBundleId(),
      entries: { 'pt-BR': [...PT_ENTRIES, ...many] },
    };
    const started = performance.now();
    const d = say('lótis, fralda de caca', snapshot({ phrases: full }));
    const ms = performance.now() - started;
    expect(d.kind).toBe('ask');
    // The JavaScriptCore host stops a call after 2 s; node is faster than a phone, so keep a wide margin.
    expect(ms).toBeLessThan(500);
  });
});

describe('wakeData with the snapshot phrases', () => {
  it.each(['pt-BR', 'en'] as const)(
    '%s: without phrases, or broken or foreign ones, the answer is byte for byte the committed one',
    (language) => {
      const plain = call('wakeData', JSON.stringify({ language }));
      for (const phrases of [null, 'x', { ...member(), version: -1 }, member(7, 'another-build')]) {
        expect(call('wakeData', JSON.stringify({ language, phrases }))).toBe(plain);
      }
      expect(JSON.stringify(wakeData(language))).toBe(
        JSON.stringify(wakeData(language, undefined)),
      );
    },
  );

  it('adds the kept phrases as `commandGrammar.extra`, the committed phrases unchanged', () => {
    const plain = wakeData('pt-BR');
    const data = wakeData('pt-BR', JSON.parse(JSON.stringify(member())));
    expect(data.commandGrammar.phrases).toEqual(plain.commandGrammar.phrases);
    const extra = data.commandGrammar.extra;
    expect(extra?.phrasesVersion).toBe(7);
    expect(extra?.phrases).toContain('fralda de caca');
    expect(extra?.phrases).toContain('nanou');
    expect(extra?.phrases).toContain('mamá de cento e vinte');
    expect(extra?.phrases).toContain('cadê a mamá');
    // The `{amount}` phrase expands to the built-in bottle's spellings (about 1,500).
    expect(extra?.phrases.length).toBeGreaterThan(1500);
    expect({ ...data.commandGrammar, extra: undefined }).toEqual(plain.commandGrammar);
    const en = wakeData('en', JSON.parse(JSON.stringify(member())));
    expect(en.commandGrammar.extra).toEqual({ phrasesVersion: 7, phrases: ['stinky diaper'] });
  });
});

describe('the queue and the drain (a phrase removed or changed before the drain)', () => {
  /** "fralda de caca" asked, "sim" said: the entry native appends. */
  function queuedFromPhrase() {
    const snap = snapshot({ phrases: member() });
    const d = say('lótis, fralda de caca', snap);
    if (d.kind !== 'ask') throw new Error(d.kind);
    const c = yes(d.pending, d.nowMs + 2000, snap);
    if (c.kind !== 'write' || c.apply.op !== 'append') throw new Error(c.kind);
    return { entry: c.apply.entry, pending: d.pending, nowMs: d.nowMs };
  }

  it('the entry holds the parsed command, never the phrase: the drain writes what was confirmed', () => {
    const { entry: e } = queuedFromPhrase();
    expect(JSON.stringify(e)).not.toContain('caca');
    // At the drain the phrase is gone (version 0, or edited to another command): the drain plans the stored command.
    const slice = planningSlice(context(NOW, []), { units: 'metric', consentOk: true });
    const moment = new Date(e.spokenAt);
    const plan = planOnSlice(e.command, slice, moment);
    expect(drainCheck(e, plan, contextFromSlice(slice, moment))).toBe('written');
  });

  it('the queued entry is still projected after the phrase is gone, so the next command plans on it', () => {
    const { entry: e } = queuedFromPhrase();
    const queue = {
      format: WAKE_QUEUE_FORMAT,
      version: WAKE_FILE_VERSION,
      accountKey: ACCOUNT,
      entries: [e],
    };
    const slice = planningSlice(context(NOW, []), { units: 'metric', consentOk: true });
    const projected = projectQueue(slice, [e]);
    expect(projected.events.some((event) => event.id === e.id)).toBe(true);
    // "Desfaz" without the phrase list: the queued diaper is removed after a "sim", never written.
    const undo = say('lótis, desfaz', snapshot(), { queue });
    if (undo.kind !== 'ask') throw new Error(undo.kind);
    expect(undo.pending.undoQueued).toBe(e.id);
  });

  it('a "sim" after the phrase was removed still writes the asked command, never another one', () => {
    const snap = snapshot({ phrases: member() });
    const d = say('lótis, fralda de caca', snap);
    if (d.kind !== 'ask') throw new Error(d.kind);
    const c = yes(d.pending, d.nowMs + 2000, snapshot());
    if (c.kind !== 'write' || c.apply.op !== 'append') throw new Error(c.kind);
    expect(c.apply.entry.command).toEqual({ kind: 'diaper', diaper: 'dirty' });
    expect(c.apply.entry.asked).toEqual(['added_phrase']);
  });

  it('an untrusted phrase entry is never written without its "sim" (tier B needs `confirmedAt`)', () => {
    const { entry: e } = queuedFromPhrase();
    expect(queueEntryOf({ ...e, confirmedAt: null })).toBeNull();
    expect(BABY).toBe(e.babyId);
  });
});
