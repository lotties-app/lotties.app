import type { ApiClient } from '../api/apiClient';
import { ApiError } from '../api/ApiError';
import { API_PREFIX } from '../sync/contract';
import type { SlotValue } from '../voice/phrases/phraseIntents';

/*
 * The voice phrases admin API (docs/design/53-voice-synonym-catalog.md section 3.6): online only, nothing is written to
 * the device's database, no route is about a baby. Every call throws `ApiError` (or a network `TypeError`).
 */

export const PHRASE_LANGUAGES = ['pt-BR', 'en'] as const;
export type PhraseLanguage = (typeof PHRASE_LANGUAGES)[number];

/** `GET /voice-phrases/admin/me`. */
export interface VoicePhrasesMe {
  name: string;
  currentVersion: number;
}

export type Slots = Readonly<Record<string, SlotValue>>;

/** Where a draft entry stands against the current version. */
export type EntryState = 'new' | 'changed' | 'published';

export interface DraftEntry {
  id: string;
  language: string;
  phrase: string;
  intent: string;
  slots: Slots;
  trusted: boolean;
  /** The entry's ETag (`If-Match` of a change or removal). */
  version: number;
  createdAt: string;
  updatedAt: string;
  state: EntryState;
}

/** An entry of the current version the draft no longer holds. */
export interface RemovedEntry {
  id: string;
  language: string;
  phrase: string;
  intent: string;
  slots: Slots;
  trusted: boolean;
}

export interface Draft {
  draftSha256: string;
  currentVersion: number;
  entries: DraftEntry[];
  removed: RemovedEntry[];
}

export interface ServerProblem {
  entryId: string | null;
  language: string | null;
  problem: string;
  conflictsWith: string | null;
}

export interface ServerCheck {
  ok: boolean;
  draftSha256: string;
  entryCount: number;
  documentBytes: number;
  problems: ServerProblem[];
  counts: { language: string; entries: number; amountEntries: number; grammarPhrases: number }[];
}

export interface VersionSummary {
  version: number;
  schema: number;
  sha256: string;
  etag: string;
  entryCount: number;
  publishedAt: string;
  publishedBy: string | null;
  republishedFrom: number | null;
}

export interface Change {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  entryId: string | null;
  version: number | null;
  before: unknown;
  after: unknown;
}

/** What an admin types for an entry (`language` is fixed once the entry exists). */
export interface EntryInput {
  language: PhraseLanguage;
  phrase: string;
  intent: string;
  slots: Slots;
  trusted: boolean;
}

/** The browser's own check, stored with the version (advisory: the server cannot verify it). */
export interface BrowserCheckReport {
  bundle: string;
  ok: boolean;
  warnings: string[];
}

export const VOICE_PHRASES_ADMIN = `${API_PREFIX}/voice-phrases/admin`;
const enc = encodeURIComponent;

export const voicePhrasePaths = {
  me: () => `${VOICE_PHRASES_ADMIN}/me`,
  entries: () => `${VOICE_PHRASES_ADMIN}/entries`,
  entry: (id: string) => `${VOICE_PHRASES_ADMIN}/entries/${enc(id)}`,
  check: () => `${VOICE_PHRASES_ADMIN}/check`,
  publish: () => `${VOICE_PHRASES_ADMIN}/publish`,
  versions: () => `${VOICE_PHRASES_ADMIN}/versions`,
  republish: (version: number) => `${VOICE_PHRASES_ADMIN}/versions/${version}/republish`,
  reset: () => `${VOICE_PHRASES_ADMIN}/draft/reset`,
  changes: (before?: string) =>
    `${VOICE_PHRASES_ADMIN}/changes?limit=50${before ? `&before=${enc(before)}` : ''}`,
};

const isMe = (value: unknown): value is VoicePhrasesMe =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as VoicePhrasesMe).name === 'string' &&
  typeof (value as VoicePhrasesMe).currentVersion === 'number';

/**
 * The caller's admin access: the answer, or null when there is none (the feature off is 404, no role 403, no session
 * 401). Never triggers the login redirect.
 */
export async function fetchVoicePhrasesMe(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<VoicePhrasesMe | null> {
  try {
    const me = await api.request<unknown>(voicePhrasePaths.me(), {
      signal,
      skipUnauthorizedHandler: true,
    });
    return isMe(me) ? me : null;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

export const fetchDraft = (api: ApiClient, signal?: AbortSignal) =>
  api.request<Draft>(voicePhrasePaths.entries(), { signal });

export const addEntry = (api: ApiClient, input: EntryInput) =>
  api.request<DraftEntry>(voicePhrasePaths.entries(), { method: 'POST', body: input });

/** A change guarded by the entry's version: a stale one is 409 `voice_phrase_entry_version_mismatch`. */
export const changeEntry = (
  api: ApiClient,
  entry: DraftEntry,
  input: Omit<EntryInput, 'language'>,
) =>
  api.request<DraftEntry>(voicePhrasePaths.entry(entry.id), {
    method: 'PUT',
    body: input,
    headers: { 'If-Match': `"${entry.version}"` },
  });

export const removeEntry = (api: ApiClient, entry: DraftEntry) =>
  api.request<void>(voicePhrasePaths.entry(entry.id), {
    method: 'DELETE',
    headers: { 'If-Match': `"${entry.version}"` },
  });

export const checkDraft = (api: ApiClient) =>
  api.request<ServerCheck>(voicePhrasePaths.check(), { method: 'POST' });

export const publishDraft = (
  api: ApiClient,
  draftSha256: string,
  browserCheck: BrowserCheckReport,
) =>
  api.request<VersionSummary>(voicePhrasePaths.publish(), {
    method: 'POST',
    body: { draftSha256, browserCheck },
  });

export const fetchVersions = (api: ApiClient, signal?: AbortSignal) =>
  api.request<VersionSummary[]>(voicePhrasePaths.versions(), { signal });

export const republishVersion = (api: ApiClient, version: number) =>
  api.request<VersionSummary>(voicePhrasePaths.republish(version), { method: 'POST' });

export const resetDraft = (api: ApiClient) =>
  api.request<Draft>(voicePhrasePaths.reset(), { method: 'POST' });

export const fetchChanges = (api: ApiClient, before?: string, signal?: AbortSignal) =>
  api.request<Change[]>(voicePhrasePaths.changes(before), { signal });
