import type { ApiClient } from '../../api/apiClient';
import type { BabyRoutineDb } from '../../db/database';
import type { VoicePhrasesCache } from '../../db/models';
import { apiPaths } from '../../sync/contract';
import type { SpeechLocale } from '../numberWords';
import { applyPhrases, type AppliedPhrases } from './phraseGate';
import {
  entriesOf,
  PHRASE_LIMITS,
  readPhraseDocument,
  readPhraseDocumentText,
  type RawPhraseDocument,
} from './phraseFormat';

/*
 * The voice phrases on the phone (docs/design/53-voice-synonym-catalog.md section 5.1), cached like the age norms
 * (ageNorms/ageNormsCache.ts): the API serves one document for everybody (`GET /voice-phrases?schema=1` with an
 * `ETag`); the phone keeps the last good copy in its account's Dexie store (deleted with it at sign-out, another store
 * per account) and works from it offline. Online it asks again at most hourly, and at the start of a wake session,
 * with `If-None-Match`. A failed request, an answer over 256 KiB (refused unread), one that is not JSON, of another
 * `format` or of an unknown `schema` keeps the last good copy (or none). Only the phone builds with hands-free fetch it
 * (`voicePhrasesFetched`); without a copy, or with version 0 (the feature off), the built-in parser alone reads.
 *
 * The phrases a parser uses are `applyPhrases(document, locale)` (every check with this build's parser), memoized on
 * the entries of that language, so a version is checked once per app run; `usablePhrases` gives null when nothing
 * was kept, so the parsers then take exactly the path they take without the feature.
 */

/** The one row's key. */
export const VOICE_PHRASES_KEY = 'current';

/** The server is asked again at most this often (and at the start of every wake session). */
export const VOICE_PHRASES_CHECK_MS = 60 * 60_000;

export type VoicePhrasesRefresh = 'updated' | 'unchanged' | 'skipped' | 'unsupported' | 'failed';

/** Whether this build fetches the list: the Android and iPhone apps of a build with hands-free (never the web app). */
export function voicePhrasesFetched(handsFreeBuild: boolean, nativeApp: boolean): boolean {
  return handsFreeBuild && nativeApp;
}

/** The cached document, or null when there is none or the stored row no longer passes the shape check. */
export async function readCachedPhraseDocument(
  db: BabyRoutineDb,
): Promise<RawPhraseDocument | null> {
  const row = await db.voicePhrases.get(VOICE_PHRASES_KEY);
  return row ? readPhraseDocument(row.document) : null;
}

/** The answer's text, or null when it is not one or is larger than a phone reads (refused unread). */
async function bodyText(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (!(data instanceof Blob) || data.size > PHRASE_LIMITS.phoneDocumentBytes) return null;
  return data.text();
}

const inFlight = new WeakMap<BabyRoutineDb, Promise<VoicePhrasesRefresh>>();

async function fetchPhrases(
  db: BabyRoutineDb,
  api: ApiClient,
  now: number,
  force: boolean,
): Promise<VoicePhrasesRefresh> {
  const cached = await db.voicePhrases.get(VOICE_PHRASES_KEY);
  // A copy that no longer passes the shape check is not revalidated: its tag would keep a bad copy.
  const good = cached && readPhraseDocument(cached.document) ? cached : undefined;
  const checkedAt = good ? Date.parse(good.checkedAt) : Number.NaN;
  if (!force && good && Number.isFinite(checkedAt) && now - checkedAt < VOICE_PHRASES_CHECK_MS) {
    return 'skipped';
  }
  const stamp = new Date(now).toISOString();
  try {
    const { status, data, headers } = await api.requestWithMeta<unknown>(apiPaths.voicePhrases(), {
      ...(good?.etag ? { headers: { 'If-None-Match': good.etag } } : {}),
      responseType: 'blob',
      skipUnauthorizedHandler: true,
    });
    if (status === 304) {
      if (!good) return 'failed';
      await db.voicePhrases.put({ ...good, checkedAt: stamp });
      return 'unchanged';
    }
    const text = await bodyText(data);
    const document = text === null ? null : readPhraseDocumentText(text);
    if (document === null) {
      // Ignored as a whole: the last good copy keeps serving, asked again after the hour.
      if (good) await db.voicePhrases.put({ ...good, checkedAt: stamp });
      return 'unsupported';
    }
    const etag = headers.get('ETag');
    const same = good !== undefined && etag !== null && etag === good.etag;
    const row: VoicePhrasesCache = {
      key: VOICE_PHRASES_KEY,
      etag,
      document,
      fetchedAt: same ? good.fetchedAt : stamp,
      checkedAt: stamp,
    };
    await db.voicePhrases.put(row);
    return same ? 'unchanged' : 'updated';
  } catch {
    // Offline, signed out or a server problem: the copy on the phone keeps serving.
    return 'failed';
  }
}

/**
 * Asks the server for the list unless the cached copy was checked within the hour (`force`: the start of a wake
 * session asks whatever the hour). Never throws; a second call while one runs shares it.
 */
export function refreshVoicePhrases(
  db: BabyRoutineDb,
  api: ApiClient,
  options: { now?: number; force?: boolean } = {},
): Promise<VoicePhrasesRefresh> {
  const running = inFlight.get(db);
  if (running) return running;
  const request = fetchPhrases(db, api, options.now ?? Date.now(), options.force === true).finally(
    () => inFlight.delete(db),
  );
  inFlight.set(db, request);
  return request;
}

/** How many applied lists are kept (two languages, an old and a new version of each). */
const MEMO_KEPT = 4;
const memo = new Map<string, AppliedPhrases>();

/**
 * `applyPhrases(document, locale)` with this build's parser, memoized on the version and the language's entries (a
 * version is checked once per app run; the same version with other entries, as in a reset test server, again).
 */
export function appliedPhrasesOf(
  document: RawPhraseDocument,
  locale: SpeechLocale,
): AppliedPhrases {
  const key = `${document.version}\u0000${locale}\u0000${JSON.stringify(entriesOf(document, locale))}`;
  const known = memo.get(key);
  if (known) return known;
  const applied = applyPhrases(document, locale);
  memo.set(key, applied);
  if (memo.size > MEMO_KEPT) memo.delete(memo.keys().next().value as string);
  return applied;
}

/** The applied list a parser takes: null when nothing was kept, so the parser runs as without the feature. */
export function usablePhrases(applied: AppliedPhrases | null): AppliedPhrases | null {
  return applied !== null && applied.entries.length > 0 ? applied : null;
}

/** What a report says about a list (numbers only, never a phrase). */
export interface PhraseCounts {
  version: number;
  kept: number;
  dropped: number;
}

export const phraseCountsOf = (applied: AppliedPhrases): PhraseCounts => ({
  version: applied.version,
  kept: applied.entries.length,
  dropped: applied.dropped.length,
});

/**
 * The applied list of `locale` from the phone's copy, asking the server first when `refresh` is set (bounded by
 * `waitMs`: a slow answer is not waited for, the copy on the phone serves and the answer updates it for next time).
 * Null without a copy. Never throws.
 */
export async function loadAppliedPhrases(
  db: BabyRoutineDb,
  api: ApiClient | null,
  locale: SpeechLocale,
  options: { refresh?: boolean; waitMs?: number; now?: number } = {},
): Promise<AppliedPhrases | null> {
  try {
    if (options.refresh && api) {
      const refresh = refreshVoicePhrases(db, api, { force: true, now: options.now });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, options.waitMs ?? 2000);
      });
      await Promise.race([refresh, timeout]);
      clearTimeout(timer);
    }
    const document = await readCachedPhraseDocument(db);
    return document === null ? null : appliedPhrasesOf(document, locale);
  } catch {
    return null;
  }
}
