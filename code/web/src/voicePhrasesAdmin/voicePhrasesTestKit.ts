import { httpError, type ApiCall } from '../test/fakeApi';
import { ApiError } from '../api/ApiError';
import {
  VOICE_PHRASES_ADMIN,
  type Change,
  type Draft,
  type DraftEntry,
  type EntryInput,
  type RemovedEntry,
  type ServerCheck,
  type ServerProblem,
  type VersionSummary,
  type VoicePhrasesMe,
} from './voicePhrasesApi';

/*
 * An in-memory voice phrases admin API for tests and the developer preview (`/dev/voice-phrases`): the routes of
 * docs/design/53-voice-synonym-catalog.md section 3.6 with the draft, entry versions (409 on a stale If-Match), publish
 * (409 on a stale draft hash), versions, republish (0 empties the list), reset and the audit list. Its server checks are
 * a small stand-in (a medicine word, a duplicate): the real ones are the API's. Synthetic phrases only.
 */

export const PHRASES_NOW = Date.parse('2026-12-08T12:00:00.000Z');

export type AccessMode = 'admin' | 'forbidden' | 'disabled';

export interface FakeVoicePhrasesOptions {
  access?: AccessMode;
  /** The published entries of version 1 (default: a few synthetic ones); [] for nothing published. */
  published?: Omit<DraftEntry, 'version' | 'createdAt' | 'updatedAt' | 'state'>[];
}

type Content = Omit<RemovedEntry, 'id'>;

const iso = (ms: number) => new Date(ms).toISOString();

export const SAMPLE_PUBLISHED: NonNullable<FakeVoicePhrasesOptions['published']> = [
  {
    id: '0b9c0000-0000-4000-8000-000000000001',
    language: 'pt-BR',
    phrase: 'fralda de caca',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
    trusted: false,
  },
  {
    id: '0b9c0000-0000-4000-8000-000000000002',
    language: 'en',
    phrase: 'stinky nappy',
    intent: 'diaper',
    slots: { diaper: 'dirty' },
    trusted: false,
  },
];

const MEDICINE_WORDS = new Set(['remedio', 'remédio', 'medicine', 'dipirona', 'dose']);

/** The slots as the server compares them: by name, whatever the order they were sent in. */
const slotsKey = (slots: Content['slots']) =>
  JSON.stringify(Object.entries(slots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const sameContent = (a: Content, b: Content) =>
  a.phrase === b.phrase &&
  a.intent === b.intent &&
  a.trusted === b.trusted &&
  slotsKey(a.slots) === slotsKey(b.slots);

export function fakeVoicePhrasesServer(options: FakeVoicePhrasesOptions = {}) {
  const access = options.access ?? 'admin';
  const published = options.published ?? SAMPLE_PUBLISHED;
  let clock = PHRASES_NOW;
  const tick = () => iso((clock += 60_000));
  let draftCounter = 1;
  let idCounter = 100;
  /** Published documents by version: id -> content. */
  const versions = new Map<number, Map<string, Content>>([[0, new Map()]]);
  const summaries: VersionSummary[] = [];
  const changes: Change[] = [];
  let entries: DraftEntry[] = [];

  const current = () => Math.max(...versions.keys());

  function addVersion(content: Map<string, Content>, republishedFrom: number | null) {
    const version = current() + 1;
    versions.set(version, content);
    summaries.unshift({
      version,
      schema: 1,
      sha256: `${'ab'.repeat(30)}${String(version).padStart(4, '0')}`,
      etag: `"voicephrases-${version}-abababab"`,
      entryCount: content.size,
      publishedAt: tick(),
      publishedBy: 'Vini',
      republishedFrom,
    });
    return summaries[0];
  }

  function audit(
    action: string,
    entryId: string | null,
    version: number | null,
    before: unknown,
    after: unknown,
  ) {
    changes.unshift({
      id: `c${changes.length + 1}`,
      at: tick(),
      actor: 'Vini',
      action,
      entryId,
      version,
      before,
      after,
    });
  }

  function draftFromVersion() {
    const now = tick();
    entries = [...(versions.get(current()) ?? new Map()).entries()].map(([id, content]) => ({
      id,
      ...content,
      version: 1,
      createdAt: now,
      updatedAt: now,
      state: 'published' as const,
    }));
  }

  if (published.length > 0) {
    addVersion(new Map(published.map(({ id, ...content }) => [id, content])), null);
    audit('publish', null, 1, null, null);
  }
  draftFromVersion();

  const stateOf = (id: string, content: Content): DraftEntry['state'] => {
    const live = versions.get(current())?.get(id);
    if (!live) return 'new';
    return sameContent(live, content) ? 'published' : 'changed';
  };

  const draftSha = () => `draft-${draftCounter}`;
  const touch = () => {
    draftCounter += 1;
    entries = entries.map((e) => ({ ...e, state: stateOf(e.id, e) }));
  };

  const draft = (): Draft => {
    const live = versions.get(current()) ?? new Map<string, Content>();
    const ids = new Set(entries.map((e) => e.id));
    return {
      draftSha256: draftSha(),
      currentVersion: current(),
      entries: entries.map((e) => ({ ...e })),
      removed: [...live.entries()]
        .filter(([id]) => !ids.has(id))
        .map(([id, content]) => ({ id, ...content })),
    };
  };

  function problemOf(input: Content, id: string | null): ServerProblem | null {
    const words = input.phrase.split(' ');
    if (words.some((w) => MEDICINE_WORDS.has(w)))
      return {
        entryId: id,
        language: input.language,
        problem: 'locked_medicine',
        conflictsWith: null,
      };
    const twin = entries.find(
      (e) => e.id !== id && e.language === input.language && e.phrase === input.phrase,
    );
    if (twin)
      return {
        entryId: id,
        language: input.language,
        problem: 'duplicate',
        conflictsWith: twin.id,
      };
    return null;
  }

  const invalid = (problem: ServerProblem) =>
    new ApiError(422, {
      code: 'voice_phrase_invalid',
      problem: problem.problem,
      conflictsWith: problem.conflictsWith,
    });

  /**
   * As the API (VoicePhraseEntry.Create / Change): `trusted: true` is accepted only when the current version holds this
   * entry saying the same (phrase, command, values), else 422 `not_published`; a new entry is never trusted.
   */
  function checkTrust(id: string | null, content: Content) {
    if (!content.trusted) return;
    const live = id ? versions.get(current())?.get(id) : undefined;
    if (!live || !sameContent({ ...live, trusted: true }, content)) {
      throw new ApiError(422, { code: 'voice_phrase_invalid', problem: 'not_published' });
    }
  }

  const versionOf = (call: ApiCall) => {
    const tag = call.headers?.['If-Match'];
    return tag ? Number(tag.replaceAll('"', '')) : null;
  };

  const check = (): ServerCheck => {
    const problems = entries
      .map((e) => problemOf(e, e.id))
      .filter((p): p is ServerProblem => p !== null);
    return {
      ok: problems.length === 0,
      draftSha256: draftSha(),
      entryCount: entries.length,
      documentBytes: 200 + entries.length * 120,
      problems,
      counts: ['pt-BR', 'en'].map((language) => ({
        language,
        entries: entries.filter((e) => e.language === language).length,
        amountEntries: entries.filter(
          (e) => e.language === language && e.phrase.includes('{amount}'),
        ).length,
        grammarPhrases: 1700,
      })),
    };
  };

  function handler(call: ApiCall): unknown {
    if (!call.path.startsWith(VOICE_PHRASES_ADMIN)) return undefined;
    if (access === 'disabled') throw httpError(404);
    if (access === 'forbidden') throw httpError(403);
    const path = call.path.slice(VOICE_PHRASES_ADMIN.length);
    const entryMatch = /^\/entries\/([^/?]+)$/.exec(path);
    const republish = /^\/versions\/(\d+)\/republish$/.exec(path);
    if (path === '/me') return { name: 'Vini', currentVersion: current() } satisfies VoicePhrasesMe;
    if (path === '/entries' && call.method === 'GET') return draft();
    if (path === '/entries' && call.method === 'POST') {
      const input = call.body as EntryInput;
      const content: Content = { ...input, trusted: input.trusted ?? false };
      const problem = problemOf(content, null);
      if (problem) throw invalid(problem);
      checkTrust(null, content);
      const now = tick();
      const id = `0b9c0000-0000-4000-8000-${String((idCounter += 1)).padStart(12, '0')}`;
      const entry: DraftEntry = {
        id,
        ...content,
        version: 1,
        createdAt: now,
        updatedAt: now,
        state: 'new',
      };
      entries = [...entries, entry];
      audit('add', id, null, null, content);
      touch();
      return entry;
    }
    if (entryMatch) {
      const id = decodeURIComponent(entryMatch[1]);
      const stored = entries.find((e) => e.id === id);
      if (!stored) throw httpError(404, 'voice_phrase_entry_not_found');
      const expected = versionOf(call);
      if (expected !== null && expected !== stored.version) {
        throw new ApiError(409, {
          code: 'voice_phrase_entry_version_mismatch',
          currentVersion: stored.version,
        });
      }
      if (call.method === 'DELETE') {
        entries = entries.filter((e) => e.id !== id);
        audit('remove', id, null, stored, null);
        touch();
        return null;
      }
      const input = call.body as Omit<EntryInput, 'language'>;
      const content: Content = {
        ...input,
        language: stored.language,
        trusted: input.trusted ?? false,
      };
      const problem = problemOf(content, id);
      if (problem) throw invalid(problem);
      checkTrust(id, content);
      const next: DraftEntry = {
        ...stored,
        ...content,
        version: stored.version + 1,
        updatedAt: tick(),
      };
      entries = entries.map((e) => (e.id === id ? next : e));
      audit(
        stored.trusted !== next.trusted ? (next.trusted ? 'trust' : 'untrust') : 'edit',
        id,
        null,
        stored,
        content,
      );
      touch();
      return entries.find((e) => e.id === id);
    }
    if (path === '/check') return check();
    if (path === '/publish') {
      const body = call.body as { draftSha256: string };
      if (body.draftSha256 !== draftSha()) {
        throw new ApiError(409, { code: 'voice_phrase_draft_changed', draftSha256: draftSha() });
      }
      const report = check();
      if (!report.ok) {
        throw new ApiError(422, { code: 'voice_phrase_check_failed', problems: report.problems });
      }
      const summary = addVersion(
        new Map(
          entries.map(({ id, language, phrase, intent, slots, trusted }) => [
            id,
            { language, phrase, intent, slots, trusted },
          ]),
        ),
        null,
      );
      audit('publish', null, summary.version, null, null);
      touch();
      return summary;
    }
    if (path === '/versions') return summaries.map((s) => ({ ...s }));
    if (republish) {
      const from = Number(republish[1]);
      const content = versions.get(from);
      if (!content) throw httpError(404, 'voice_phrase_version_not_found');
      const summary = addVersion(new Map(content), from);
      audit('republish', null, summary.version, null, null);
      touch();
      return summary;
    }
    if (path === '/draft/reset') {
      draftFromVersion();
      audit('reset_draft', null, null, null, null);
      touch();
      return draft();
    }
    if (path.startsWith('/changes')) {
      const before = new URLSearchParams(path.split('?')[1] ?? '').get('before');
      return changes.filter((c) => !before || c.at < before).slice(0, 50);
    }
    throw httpError(404);
  }

  return {
    handler,
    /** The draft as the server holds it now. */
    entries: () => entries,
    /** Changes the draft behind the screen's back (another admin). */
    touchDraft: () => {
      draftCounter += 1;
    },
  };
}
