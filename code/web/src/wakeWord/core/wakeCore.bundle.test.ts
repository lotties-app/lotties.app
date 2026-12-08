import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import adversarialEn from '../../handsFree/adversarialCorpus.en.json';
import adversarialPt from '../../handsFree/adversarialCorpus.json';
import { planningSlice } from '../../handsFree/planningSlice';
import wakePtVectors from '../../handsFree/wakeCommandVectors.json';
import wakeEnVectors from '../../handsFree/wakeEnglishVectors.json';
import {
  WAKE_FILE_VERSION,
  WAKE_QUEUE_FORMAT,
  WAKE_SNAPSHOT_FORMAT,
  wakeSnapshotOf,
  type WakeQueueEntry,
  type WakeSnapshotFile,
} from '../../handsFree/wakeQueue';
import { ACCOUNT, allContexts, BABY, MIN, withTold } from '../../test/handsFreeContexts';
import type { HandsFreeContext } from '../../handsFree/handsFreeRules';
import { snapshotPhrasesFrom } from '../../handsFree/wakeSnapshot';
import { phraseDoc } from '../../test/voicePhraseLists';
import { applyPhrases } from '../../voice/phrases/phraseGate';
import { coreBundleId } from './coreBundle';
import type { CoreDecision, Lang } from './coreContract';
import { call } from './wakeCore';

/*
 * The JavaScriptCore bundle of the wake word core (docs/design/51-wake-word.md section 17, D3), checked without a Mac:
 * it is built with the real Vite config (vite.wake-core.config.ts), its code (comments left out) is scanned for what
 * iOS 16's JavaScriptCore may not have or the core may not use, and it is run in a bare `node:vm` context with `Intl`
 * deleted and `Date.now`, `new Date()`, `Math.random` and the locale methods throwing (no DOM or host object exists
 * there). Every case below goes through the bundle there and through the TypeScript modules called directly, and the
 * two answers must be the same text: both vector files, both adversarial corpora after every wake form, the seven
 * fixture logs, both unit systems, the policy on and off, the blocked snapshots, every queue state, undo, "sim" and its
 * answers, and `wakeData` of both languages.
 *
 * With WRITE_WAKE_CORE_VECTORS=<path> the cases and the bundle's answers are written as the vector file of design 51
 * section 17.3.5 (CI only, never committed), which the Swift tests run through the real JavaScriptCore.
 */

const WEB = path.resolve(__dirname, '../../..');
let outDir = '';
let bundle = '';

interface Core {
  call(name: string, input: string): string;
}
let core: Core;

/** The guards a vm context gets before the bundle runs: what the core must never call throws, `Intl` is gone. */
const GUARDS = `
  delete globalThis.Intl;
  delete globalThis.console;
  // What iOS 16's JavaScriptCore does not have (Safari 17 and later): gone, so a use throws.
  if (globalThis.Iterator) {
    for (const name of ['map', 'filter', 'take', 'drop', 'flatMap', 'reduce', 'toArray', 'forEach', 'some', 'every', 'find']) {
      delete globalThis.Iterator.prototype[name];
    }
    delete globalThis.Iterator.from;
  }
  delete globalThis.Iterator;
  delete Object.groupBy;
  delete Map.groupBy;
  delete Promise.withResolvers;
  delete Array.fromAsync;
  delete String.prototype.isWellFormed;
  delete String.prototype.toWellFormed;
  for (const name of ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom']) {
    delete Set.prototype[name];
  }
  delete ArrayBuffer.prototype.transfer;
  delete Atomics.waitAsync;
  const forbidden = (name) => function () { throw new Error('forbidden: ' + name); };
  Date.now = forbidden('Date.now');
  Math.random = forbidden('Math.random');
  String.prototype.localeCompare = forbidden('localeCompare');
  String.prototype.toLocaleLowerCase = forbidden('toLocaleLowerCase');
  String.prototype.toLocaleUpperCase = forbidden('toLocaleUpperCase');
  Number.prototype.toLocaleString = forbidden('toLocaleString');
  Array.prototype.toLocaleString = forbidden('toLocaleString');
  Date.prototype.toLocaleString = forbidden('toLocaleString');
  Date.prototype.toLocaleDateString = forbidden('toLocaleDateString');
  Date.prototype.toLocaleTimeString = forbidden('toLocaleTimeString');
  globalThis.Date = new Proxy(Date, {
    construct(target, args, newTarget) {
      if (args.length === 0) throw new Error('forbidden: new Date()');
      return Reflect.construct(target, args, newTarget);
    },
    apply() { throw new Error('forbidden: Date()'); },
  });
`;

function loadInVm(code: string): Core {
  const context = vm.createContext({});
  vm.runInContext(GUARDS, context);
  vm.runInContext(code, context);
  return vm.runInContext('globalThis.LottiesWakeCore', context) as Core;
}

/** The bundle's code without its comments (they quote the design, which names what the code must not use). */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

/** What the core may not use or iOS 16's JavaScriptCore may not have (design 51 D3), by name. */
const FORBIDDEN: readonly [string, RegExp][] = [
  ['Intl', /\bIntl\b/],
  ['toLocale*', /\.toLocale\w*\(/],
  ['localeCompare', /\blocaleCompare\b/],
  ['window', /\bwindow\b/],
  ['document', /\bdocument\b/],
  ['navigator', /\bnavigator\b/],
  ['localStorage', /\blocalStorage\b/],
  ['sessionStorage', /\bsessionStorage\b/],
  ['indexedDB', /\bindexedDB\b/],
  ['fetch', /\bfetch\s*\(/],
  ['crypto', /\bcrypto\b/],
  ['TextEncoder', /\bTextEncoder\b/],
  ['URL', /\bURL\s*\(|\bURL\./],
  ['structuredClone', /\bstructuredClone\b/],
  ['setTimeout', /\bsetTimeout\b/],
  ['setInterval', /\bsetInterval\b/],
  ['queueMicrotask', /\bqueueMicrotask\b/],
  ['performance', /\bperformance\b/],
  ['console', /\bconsole\b/],
  ['Math.random', /\bMath\.random\b/],
  ['new Date()', /\bnew Date\(\s*\)/],
  ['lookbehind', /\(\?<[=!]/],
  ['Object.groupBy', /\bgroupBy\b/],
  ['Promise.withResolvers', /\bwithResolvers\b/],
  ['isWellFormed', /\bisWellFormed\b|\btoWellFormed\b/],
  ['Array.fromAsync', /\bfromAsync\b/],
  [
    'iterator helpers',
    /\.(keys|values|entries)\(\)\s*\.(map|filter|take|drop|flatMap|reduce|toArray|forEach|some|every|find)\(|\bIterator\b/,
  ],
  [
    'Set algebra',
    /\.(union|intersection|difference|symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\(/,
  ],
];

/**
 * Every `Date.now` in the code: only as a default parameter of a shared helper the core always calls with its clock
 * (`now = Date.now()`); the vm guard throws on any call, so a reached one fails the comparison.
 */
const dateNowOutsideDefaults = (code: string) =>
  code.replace(/\bnow = Date\.now\(\)/g, '').match(/\bDate\.now\b/g) ?? [];

function scan(code: string): string[] {
  const text = codeOnly(code);
  const found = FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  if (dateNowOutsideDefaults(text).length > 0) found.push('Date.now');
  return found;
}

beforeAll(async () => {
  outDir = mkdtempSync(path.join(os.tmpdir(), 'lotties-wake-core-'));
  await build({
    configFile: path.join(WEB, 'vite.wake-core.config.ts'),
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  });
  bundle = readFileSync(path.join(outDir, 'lotties-wake-core.js'), 'utf8');
  core = loadInVm(bundle);
}, 180_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

/* ---------- the cases ---------- */

interface Case {
  name: string;
  input: string;
  /**
   * Also in the vector file. The file keeps it to a size the Swift jobs can read (each input carries a whole
   * snapshot): every vector on every log with one units/policy pair per log, every corpus sentence bare and after one
   * wake form, the first sentences after every wake form, and every queue, blocked, confirm and data case. The vm
   * comparison above runs every case.
   */
  file?: boolean;
}

let ids = 0;
const nextId = () => {
  ids += 1;
  return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
};

const LOGS = allContexts();
const UNITS = ['metric', 'us'] as const;

function snapshotOf(
  context: HandsFreeContext,
  units: 'metric' | 'us',
  confirmEveryWrite: boolean,
): WakeSnapshotFile {
  const file: WakeSnapshotFile = {
    format: WAKE_SNAPSHOT_FORMAT,
    version: WAKE_FILE_VERSION,
    accountKey: ACCOUNT,
    writtenAt: context.now.getTime() - 20 * MIN,
    confirmEveryWrite,
    blocked: null,
    slice: planningSlice(context, { units, consentOk: true }),
  };
  return JSON.parse(JSON.stringify(file)) as WakeSnapshotFile;
}

const BLOCKED = (['no_baby', 'role_cannot_log', 'consent_required'] as const).map((blocked) => ({
  format: WAKE_SNAPSHOT_FORMAT,
  version: WAKE_FILE_VERSION,
  accountKey: ACCOUNT,
  writtenAt: LOGS[0][1].now.getTime(),
  confirmEveryWrite: true,
  blocked,
  slice: null,
}));

/** The queue states of wakeQueue.test.ts, at a log's moment. */
function queues(now: Date, slice: WakeSnapshotFile['slice']): unknown[] {
  const at = (minutes: number) => now.getTime() - minutes * MIN;
  const entry = (n: number, minutes: number, extra: Partial<WakeQueueEntry>): WakeQueueEntry => ({
    id: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`,
    account: ACCOUNT,
    babyId: BABY,
    spokenAt: at(minutes),
    command: { kind: 'sleep_start' },
    tier: 'A',
    confirmedAt: null,
    preOutcome: 'sleep_started',
    asked: [],
    target: null,
    told: '',
    ...extra,
  });
  // `told` as the core fills it on this log (an entry another account's or broken keeps what it has).
  const envelope = (entries: unknown[]) => ({
    format: WAKE_QUEUE_FORMAT,
    version: WAKE_FILE_VERSION,
    accountKey: ACCOUNT,
    entries: entries.map((e) =>
      slice && (e as WakeQueueEntry).command ? withTold(slice, [e as WakeQueueEntry])[0] : e,
    ),
  });
  return [
    null,
    envelope([]),
    envelope([entry(1, 40, {})]),
    envelope([
      entry(2, 10, { command: { kind: 'diaper', diaper: 'wet' }, preOutcome: 'diaper_logged' }),
    ]),
    envelope([
      entry(3, 5, {
        command: { kind: 'bottle', amountMl: 120, content: null },
        preOutcome: 'bottle_logged',
        tier: 'B',
        asked: ['always_ask'],
        confirmedAt: at(5) + 4000,
      }),
    ]),
    {
      ...envelope([]),
      entries: slice
        ? withTold(slice, [
            entry(4, 30, {}),
            entry(5, 10, {
              command: { kind: 'sleep_end' },
              preOutcome: 'sleep_ended',
              target: entry(4, 30, {}).id,
            }),
          ])
        : [],
    },
    envelope([{ text: 'ela dormiu' }, entry(6, 5, { account: 'another-account' })]),
    { format: WAKE_QUEUE_FORMAT, version: 2, accountKey: ACCOUNT, entries: [] },
  ];
}

function decideCase(
  language: Lang,
  alternatives: string[],
  context: HandsFreeContext,
  snapshot: unknown,
  queue: unknown,
): Case {
  const spokenAt = context.now.getTime() + 5_000;
  return {
    name: 'decide',
    input: JSON.stringify({
      language,
      nowMs: spokenAt + 1_500,
      accountKey: ACCOUNT,
      utterance: {
        id: nextId(),
        spokenAt,
        alternatives,
        confidences: alternatives.map(() => null),
      },
      snapshot,
      queue,
    }),
  };
}

const ptPrefixes = (wakePtVectors.prefixes as Record<string, string[]>)['pt-BR'];
const enPrefixes = wakeEnVectors.prefixes;
const ptCorpus = adversarialPt.cases.map((c) => c.text);
const enCorpus = Object.values(adversarialEn.groups).flat() as string[];

/** Every vector of both files as an n-best list, with its language. */
const VECTORS: [Lang, string[]][] = [
  ...wakePtVectors.commands.map((c) => ['pt-BR', [c.text]] as [Lang, string[]]),
  ...wakePtVectors.cases.map((c) => [c.locale, [c.text]] as [Lang, string[]]),
  ...wakePtVectors.nBest.map((c) => [c.locale, c.alternatives] as [Lang, string[]]),
  ...wakeEnVectors.commands.map((c) => ['en', [c.text]] as [Lang, string[]]),
  ...wakeEnVectors.cases.map((c) => ['en', [c.text]] as [Lang, string[]]),
  ...wakeEnVectors.nBest.map((c) => ['en', c.alternatives] as [Lang, string[]]),
];

/** The phrases the queue states are decided with (writes, the undo, the questions). */
const QUEUE_PHRASES: [Lang, string][] = [
  ['pt-BR', 'lótis, dormiu'],
  ['pt-BR', 'lótis, acordou'],
  ['pt-BR', 'lótis, desfazer'],
  ['pt-BR', 'lótis, fralda de xixi'],
  ['pt-BR', 'lótis, mamadeira de 120'],
  ['pt-BR', 'lótis, quanto leite hoje'],
  ['pt-BR', 'lótis, acaba de dormir'],
  ['en', 'lotties, fell asleep'],
  ['en', 'lotties, woke up'],
  ['en', 'lotties, undo'],
  ['en', 'lotties, wet diaper'],
  ['en', 'lotties, when was the last feed'],
  ['en', 'lotties, she just fell asleep'],
  ['en', 'lotties, pause listening'],
];

function decideCases(): Case[] {
  const cases: Case[] = [];
  // Every vector, on every log, in both unit systems, with the policy on and off.
  for (const [log, [, context]] of LOGS.entries()) {
    for (const [u, units] of UNITS.entries()) {
      for (const [p, policy] of [true, false].entries()) {
        const snapshot = snapshotOf(context, units, policy);
        const file = (u * 2 + p) % 4 === log % 4;
        for (const [language, alternatives] of VECTORS) {
          cases.push({ ...decideCase(language, alternatives, context, snapshot, null), file });
        }
      }
    }
  }
  // Both corpora after every wake form; the log, units and policy turn with each sentence.
  let turn = 0;
  const corpus = (language: Lang, prefixes: readonly string[], texts: readonly string[]) => {
    for (const [t, text] of texts.entries()) {
      for (const [f, prefix] of prefixes.entries()) {
        turn += 1;
        const [, context] = LOGS[turn % LOGS.length];
        const snapshot = snapshotOf(context, UNITS[turn % 2], Math.floor(turn / 2) % 2 === 0);
        const file = f === 0 || f === t % prefixes.length || t < 12;
        cases.push({
          ...decideCase(language, [`${prefix}${text}`], context, snapshot, null),
          file,
        });
      }
    }
  };
  corpus('pt-BR', ptPrefixes, ptCorpus);
  corpus('en', enPrefixes, enCorpus);
  // Every queue state, on every log, with the phrases that read or change it.
  for (const [, context] of LOGS) {
    const snapshot = snapshotOf(context, 'metric', false);
    for (const queue of queues(context.now, snapshot.slice)) {
      for (const [language, phrase] of QUEUE_PHRASES) {
        cases.push(decideCase(language, [phrase], context, snapshot, queue));
      }
    }
  }
  // Blocked, missing, another account's and broken snapshots; silence; a broken clock.
  const [, day] = LOGS[1];
  for (const snapshot of [
    ...BLOCKED,
    null,
    { ...snapshotOf(day, 'metric', true), accountKey: 'another-account' },
    { nope: true },
  ]) {
    for (const [language, phrase] of QUEUE_PHRASES) {
      cases.push(decideCase(language, [phrase], day, snapshot, null));
    }
  }
  cases.push(decideCase('pt-BR', [''], day, snapshotOf(day, 'metric', true), null));
  cases.push(decideCase('en', ['lotties'], day, snapshotOf(day, 'metric', true), null));
  return cases;
}

/** The voice phrases of the phrase cases (design 53 section 5.3), and what is said with them. */
const PHRASE_ENTRIES: Record<Lang, unknown[]> = {
  'pt-BR': [
    {
      id: 'p1',
      phrase: 'fralda de caca',
      intent: 'diaper',
      slots: { diaper: 'dirty' },
      trusted: false,
    },
    { id: 'p2', phrase: 'nanou', intent: 'sleep_start', slots: {}, trusted: true },
    {
      id: 'p3',
      phrase: 'mamá de {amount}',
      intent: 'bottle',
      slots: { content: null },
      trusted: true,
    },
    { id: 'p4', phrase: 'cadê a mamá', intent: 'ask_last_feed', slots: {}, trusted: false },
  ],
  en: [
    {
      id: 'e1',
      phrase: 'stinky diaper',
      intent: 'diaper',
      slots: { diaper: 'dirty' },
      trusted: false,
    },
    { id: 'e2', phrase: 'conked out', intent: 'sleep_start', slots: {}, trusted: true },
  ],
};

const PHRASE_SENTENCES: [Lang, string][] = [
  ['pt-BR', 'lótis, fralda de caca'],
  ['pt-BR', 'lótis, nanou'],
  ['pt-BR', 'lótis, mamá de 120'],
  ['pt-BR', 'lótis, mamá de 15'],
  ['pt-BR', 'lótis, cadê a mamá'],
  ['pt-BR', 'lótis, fralda de caca?'],
  ['pt-BR', 'lótis, não fralda de caca'],
  ['en', 'lotties, stinky diaper'],
  ['en', 'lotties, conked out'],
];

const CONFIRMATIONS: [Lang, string[], (number | null)[]][] = [
  ['pt-BR', ['sim'], [0.9]],
  ['pt-BR', ['sim'], [0.5]],
  ['pt-BR', ['sim'], [null]],
  ['pt-BR', ['pode'], [0.95]],
  ['pt-BR', ['não'], [0.9]],
  ['pt-BR', ['sim', 'não'], [0.9, 0.2]],
  ['pt-BR', ['sim sim'], [0.9]],
  ['pt-BR', ['sím'], [0.9]],
  ['pt-BR', [''], [null]],
  ['pt-BR', [], []],
  ['en', ['yes'], [0.9]],
  ['en', ['yeah'], [0.7]],
  ['en', ['yes please'], [0.9]],
  ['en', ['no'], [0.9]],
  ['en', ['nope'], [0.9]],
  ['en', ['sim'], [0.9]],
];

const BAD_INPUTS: Case[] = [
  { name: 'decide', input: 'not json' },
  { name: 'decide', input: '{}' },
  { name: 'decide', input: JSON.stringify({ language: 'es', nowMs: 1, accountKey: ACCOUNT }) },
  { name: 'wakeData', input: '{"language":"fr"}' },
  { name: 'confirmation', input: '{"language":"en","alternatives":["yes"],"confidences":[]}' },
  { name: 'confirm', input: '{"language":"en"}' },
  { name: 'nothing', input: '{}' },
  { name: '__proto__', input: '{}' },
];

/** The answer without the build's name (the direct call has none). */
const comparable = (name: string, output: string) => {
  if (name !== 'version') return output;
  const parsed = JSON.parse(output) as { ok: boolean; value?: { bundle?: string } };
  if (parsed.value) delete parsed.value.bundle;
  return JSON.stringify(parsed);
};

function compareAll(cases: readonly Case[]): { mismatches: string[]; outputs: string[] } {
  const mismatches: string[] = [];
  const outputs: string[] = [];
  for (const c of cases) {
    const fromBundle = core.call(c.name, c.input);
    const direct = call(c.name, c.input);
    outputs.push(fromBundle);
    if (
      fromBundle.includes('"exception"') ||
      comparable(c.name, fromBundle) !== comparable(c.name, direct)
    ) {
      mismatches.push(
        `${c.name} ${c.input.slice(0, 300)}\n  bundle: ${fromBundle.slice(0, 300)}\n  direct: ${direct.slice(0, 300)}`,
      );
    }
  }
  return { mismatches, outputs };
}

const ALL: { cases: Case[]; outputs: string[] } = { cases: [], outputs: [] };

describe('the wake core bundle (design 51 D3)', () => {
  it('uses nothing iOS 16 lacks or the core may not use (code scanned, comments left out)', () => {
    expect(scan(bundle)).toEqual([]);
    expect(bundle.length).toBeGreaterThan(50_000);
    expect(bundle).toContain('LottiesWakeCore');
  });

  it('runs in a bare context: the guards are on, the core loads, selfCheck passes', () => {
    const context = vm.createContext({});
    vm.runInContext(GUARDS, context);
    expect(() => vm.runInContext('Intl.NumberFormat', context)).toThrow();
    expect(() => vm.runInContext('Date.now()', context)).toThrow(/forbidden/);
    expect(() => vm.runInContext('new Date()', context)).toThrow(/forbidden/);
    expect(() => vm.runInContext('Math.random()', context)).toThrow(/forbidden/);
    expect(() => vm.runInContext('"a".localeCompare("b")', context)).toThrow(/forbidden/);
    expect(() => vm.runInContext('window', context)).toThrow();
    expect(() => vm.runInContext('console.log(1)', context)).toThrow();
    expect(() => vm.runInContext('[1].values().map((x) => x)', context)).toThrow();
    expect(() => vm.runInContext('new Set([1]).union(new Set())', context)).toThrow();
    expect(vm.runInContext('new Date(0).toISOString()', context)).toBe('1970-01-01T00:00:00.000Z');
    expect(JSON.parse(core.call('selfCheck', '{}'))).toEqual({
      ok: true,
      value: { ok: true, problems: [] },
    });
    expect(JSON.parse(core.call('version', '{}')).value).toMatchObject({
      core: 1,
      snapshotFormat: 1,
      queueFormat: 1,
    });
  });

  it('fails the scan and the comparison when the code uses Intl, Date.now, Math.random or a DOM global', () => {
    // Inside `version()`, which `call` runs inside its try: a forbidden use becomes the `exception` answer.
    const entry = 'function version() {';
    expect(bundle).toContain(entry);
    for (const [use, name] of [
      ['new Intl.NumberFormat("en").format(1);', 'Intl'],
      ['Date.now();', 'Date.now'],
      ['Math.random();', 'Math.random'],
      ['window.name;', 'window'],
      ['document.title;', 'document'],
      ['[1].values().map((x) => x).toArray();', 'iterator helpers'],
      ['Object.groupBy([1], (x) => x);', 'Object.groupBy'],
    ] as const) {
      const tainted = bundle.replace(entry, `${entry} ${use}`);
      expect(scan(tainted), name).toContain(name);
      const taintedCore = loadInVm(tainted);
      const answer = taintedCore.call('version', '{}');
      expect(answer, name).toBe('{"ok":false,"error":"exception"}');
      expect(comparable('version', answer)).not.toBe(comparable('version', call('version', '{}')));
    }
  });

  it('reads every fixture snapshot (the comparisons below plan on real slices)', () => {
    for (const [name, context] of LOGS) {
      for (const units of UNITS) {
        expect(wakeSnapshotOf(snapshotOf(context, units, true)), name).not.toBeNull();
      }
    }
  });

  it('answers every decide case as the TypeScript modules do', () => {
    const cases = decideCases();
    const { mismatches, outputs } = compareAll(cases);
    expect(mismatches.slice(0, 5)).toEqual([]);
    ALL.cases.push(...cases);
    ALL.outputs.push(...outputs);
    // The cases reach every kind of answer.
    const kinds = new Set(
      outputs.map((o) => (JSON.parse(o) as { value: CoreDecision }).value.kind),
    );
    expect([...kinds].sort()).toEqual(['ask', 'control', 'ignored', 'info', 'refused', 'write']);
  }, 600_000);

  it('confirms every question it asked as the TypeScript modules do, a "sim" in time and a late one', () => {
    const cases: Case[] = [];
    for (const [index, c] of ALL.cases.entries()) {
      const decision = (JSON.parse(ALL.outputs[index]) as { value: CoreDecision }).value;
      if (c.name !== 'decide' || decision.kind !== 'ask') continue;
      const input = JSON.parse(c.input) as {
        language: Lang;
        nowMs: number;
        snapshot: unknown;
        queue: unknown;
      };
      for (const later of [3_000, 61_000]) {
        cases.push({
          file: c.file !== false,
          name: 'confirm',
          input: JSON.stringify({
            language: input.language,
            nowMs: input.nowMs + later,
            accountKey: ACCOUNT,
            pending: decision.pending,
            snapshot: input.snapshot,
            queue: input.queue,
          }),
        });
      }
    }
    expect(cases.length).toBeGreaterThan(100);
    const { mismatches, outputs } = compareAll(cases);
    expect(mismatches.slice(0, 5)).toEqual([]);
    const kinds = outputs.map((o) => (JSON.parse(o) as { value: CoreDecision }).value);
    expect(kinds.some((d) => d.kind === 'write' && d.apply.op === 'append')).toBe(true);
    expect(kinds.some((d) => d.kind === 'write' && d.apply.op === 'remove')).toBe(true);
    expect(kinds.some((d) => d.kind === 'refused')).toBe(true);
    ALL.cases.push(...cases);
    ALL.outputs.push(...outputs);
  }, 300_000);

  it('answers confirmations, wakeData, version and bad input as the TypeScript modules do', () => {
    const cases: Case[] = [
      ...CONFIRMATIONS.map(([language, alternatives, confidences]) => ({
        name: 'confirmation',
        input: JSON.stringify({ language, alternatives, confidences }),
      })),
      { name: 'wakeData', input: '{"language":"pt-BR"}' },
      { name: 'wakeData', input: '{"language":"en"}' },
      { name: 'version', input: '{}' },
      { name: 'selfCheck', input: '{}' },
    ];
    const { mismatches, outputs } = compareAll(cases);
    expect(mismatches).toEqual([]);
    for (const c of BAD_INPUTS) {
      const answer = core.call(c.name, c.input);
      expect(answer).toBe(call(c.name, c.input));
      expect(answer).toMatch(/^\{"ok":false,"error":"(bad_input|unknown_entry)"\}$/);
    }
    ALL.cases.push(...cases, ...BAD_INPUTS);
    ALL.outputs.push(...outputs, ...BAD_INPUTS.map((c) => core.call(c.name, c.input)));
  });

  it('reads the snapshot voice phrases as the TypeScript modules do (design 53 section 5.3)', () => {
    // The app and the bundle name the same build (build-info.ts `wakeCoreBundleId`): the page's phrases are its own.
    const own = (JSON.parse(core.call('version', '{}')) as { value: { bundle: string } }).value
      .bundle;
    expect(own).toBe(coreBundleId());
    const raw = (language: Lang, list: unknown[]) =>
      applyPhrases({ ...phraseDoc(language, list), version: 5 }, language);
    const member = (bundleName: string) =>
      snapshotPhrasesFrom(
        [raw('pt-BR', PHRASE_ENTRIES['pt-BR']), raw('en', PHRASE_ENTRIES.en)],
        bundleName,
      );
    const cases: Case[] = [];
    for (const phrases of [member(own), member('another-build'), { broken: true }]) {
      for (const [log, [, context]] of LOGS.entries()) {
        const snapshot = {
          ...snapshotOf(context, UNITS[log % 2], log % 3 === 0),
          phrases,
        };
        for (const [language, text] of PHRASE_SENTENCES) {
          cases.push(decideCase(language, [text], context, snapshot, null));
        }
      }
    }
    for (const language of ['pt-BR', 'en'] as const) {
      for (const phrases of [member(own), member('another-build'), null, 'x']) {
        cases.push({ name: 'wakeData', input: JSON.stringify({ language, phrases }) });
      }
    }
    const { mismatches, outputs } = compareAll(cases);
    expect(mismatches.slice(0, 5)).toEqual([]);
    const asks = outputs
      .map((o) => (JSON.parse(o) as { value: CoreDecision }).value)
      .filter((d): d is Extract<CoreDecision, { kind: 'ask' }> => d?.kind === 'ask');
    expect(asks.some((d) => d.pending.asked.includes('added_phrase'))).toBe(true);
    // The "sim" to each of them, in the bundle and directly.
    const confirms: Case[] = [];
    for (const [index, c] of cases.entries()) {
      const decision = (JSON.parse(outputs[index]) as { value: CoreDecision }).value;
      if (c.name !== 'decide' || decision.kind !== 'ask') continue;
      const input = JSON.parse(c.input) as { language: Lang; nowMs: number; snapshot: unknown };
      confirms.push({
        name: 'confirm',
        input: JSON.stringify({
          language: input.language,
          nowMs: input.nowMs + 3_000,
          accountKey: ACCOUNT,
          pending: decision.pending,
          snapshot: input.snapshot,
          queue: null,
        }),
      });
    }
    const confirmed = compareAll(confirms);
    expect(confirmed.mismatches.slice(0, 5)).toEqual([]);
    ALL.cases.push(...cases, ...confirms);
    ALL.outputs.push(...outputs, ...confirmed.outputs);
  }, 300_000);

  it('measures the phrase path in the bundle (a bare vm, not a phone: indicative only)', () => {
    const own = (JSON.parse(core.call('version', '{}')) as { value: { bundle: string } }).value
      .bundle;
    const [, day] = LOGS[1];
    // The limits: 200 entries, 4 of them `{amount}` phrases (design 53 section 3.2).
    const many = [
      ...PHRASE_ENTRIES['pt-BR'],
      ...['de leite', 'do peito', 'de fórmula'].map((tail, i) => ({
        id: `amount-${i}`,
        phrase: `mamá ${tail} de {amount}`,
        intent: 'bottle',
        slots: { content: null },
        trusted: true,
      })),
      ...Array.from({ length: 190 }, (_, i) => ({
        id: `wet-${i}`,
        phrase: `fralda ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}xo`,
        intent: 'diaper',
        slots: { diaper: 'wet' },
        trusted: false,
      })),
    ];
    const phrases = { version: 5, bundle: own, entries: { 'pt-BR': many } };
    const snapshot = { ...snapshotOf(day, 'metric', false), phrases };
    // A fresh context, as at a session start: the first calls pay for the caches the phrase checks build.
    const fresh = loadInVm(bundle);
    const timed = (name: string, input: string) => {
      const started = process.hrtime.bigint();
      const output = fresh.call(name, input);
      return { output, ms: Number(process.hrtime.bigint() - started) / 1e6 };
    };
    const first = timed(
      'decide',
      decideCase('pt-BR', ['lótis, fralda de caca'], day, snapshot, null).input,
    );
    const again = timed(
      'decide',
      decideCase('pt-BR', ['lótis, fralda de caca'], day, snapshot, null).input,
    );
    const data = timed('wakeData', JSON.stringify({ language: 'pt-BR', phrases }));
    const plain = timed('wakeData', JSON.stringify({ language: 'pt-BR' }));
    const value = (
      JSON.parse(data.output) as {
        value: { commandGrammar: { phrases: string[]; extra?: { phrases: string[] } } };
      }
    ).value;
    const extra = value.commandGrammar.extra?.phrases.length ?? 0;
    const grammarJson = JSON.stringify([
      ...value.commandGrammar.phrases,
      ...(value.commandGrammar.extra?.phrases ?? []),
    ]);
    // Printed for the task report (design 53 V7): the core's share of a start and of a decision, and the grammar size.
    process.stdout.write(
      `[V7 measure] decide first ${first.ms.toFixed(1)} ms, again ${again.ms.toFixed(1)} ms; ` +
        `wakeData ${data.ms.toFixed(1)} ms (without phrases ${plain.ms.toFixed(1)} ms); ` +
        `base ${value.commandGrammar.phrases.length} + extra ${extra} phrases; ` +
        `grammar JSON ${grammarJson.length} chars; bundle ${bundle.length} chars\n`,
    );
    expect((JSON.parse(first.output) as { value: CoreDecision }).value.kind).toBe('ask');
    expect(extra).toBeGreaterThan(5_000);
    expect(value.commandGrammar.phrases.length + extra).toBeLessThanOrEqual(20_000);
    expect(first.ms).toBeLessThan(2_000);
    expect(data.ms).toBeLessThan(2_000);
  });

  it('writes the vector file for the Swift tests when asked (WRITE_WAKE_CORE_VECTORS)', () => {
    const target = process.env.WRITE_WAKE_CORE_VECTORS;
    if (!target) return;
    const file = {
      format: 'lotties-wake-core-vectors',
      version: 1,
      bundleSha256: createHash('sha256')
        .update(readFileSync(path.join(outDir, 'lotties-wake-core.js')))
        .digest('hex'),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      cases: ALL.cases
        .map((c, index) => ({
          name: c.name,
          input: c.input,
          output: ALL.outputs[index],
          file: c.file,
        }))
        .filter((c) => c.file !== false)
        .map(({ name, input, output }) => ({ name, input, output })),
    };
    writeFileSync(target, JSON.stringify(file));
    expect(file.cases.length).toBeGreaterThan(5_000);
  });
});
