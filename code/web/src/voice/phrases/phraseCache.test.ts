import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../../db/database';
import { fakeApi, FakeResponse, networkError, notModified, testDatabase } from '../../test/fakeApi';
import { settleSync } from '../../test/renderApp';
import {
  appliedPhrasesOf,
  loadAppliedPhrases,
  readCachedPhraseDocument,
  refreshVoicePhrases,
  usablePhrases,
  VOICE_PHRASES_CHECK_MS,
  VOICE_PHRASES_KEY,
  voicePhrasesFetched,
} from './phraseCache';
import { PHRASE_LIMITS } from './phraseFormat';

/*
 * The voice phrases cache (docs/design/53-voice-synonym-catalog.md sections 3.6, 5.1 and 5.5): fetched with its ETag
 * (`?schema=1`), asked again at most hourly (or at a wake session's start) with If-None-Match, kept on a 304; a bad,
 * oversized or unknown-schema document and a failed request keep the last good copy; version 0 or nothing kept gives
 * the parsers no list at all.
 */

let db: BabyRoutineDb;
const T0 = Date.parse('2026-12-08T10:00:00.000Z');
const PATH = '/api/v1/voice-phrases?schema=1';

const doc = (version: number, entries: unknown[] = []) => ({
  format: 'lotties-voice-phrases',
  schema: 1,
  version,
  publishedAt: version === 0 ? null : '2026-12-07T10:00:00Z',
  languages: version === 0 ? {} : { 'pt-BR': entries, en: [] },
});

const CACA = {
  id: 'e1',
  phrase: 'fralda de caca',
  intent: 'diaper',
  slots: { diaper: 'dirty' },
  trusted: true,
};

/** The server's answer as the API client gives it with `responseType: 'blob'`. */
const answer = (body: unknown, etag: string | null = '"voicephrases-7-abcdef12"') =>
  new FakeResponse(
    new Blob([typeof body === 'string' ? body : JSON.stringify(body)], {
      type: 'application/json',
    }),
    etag === null ? {} : { ETag: etag },
  );

async function seed(version: number, etag: string, checkedAt = T0) {
  const { api } = fakeApi(() => answer(doc(version, [CACA]), etag));
  expect(await refreshVoicePhrases(db, api, { now: checkedAt })).toBe('updated');
}

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await settleSync();
  await db.delete();
});

describe('refreshVoicePhrases', () => {
  it('stores the document with its ETag the first time, asking for schema 1 as a file', async () => {
    const { api, calls } = fakeApi(() => answer(doc(7, [CACA])));

    expect(await refreshVoicePhrases(db, api, { now: T0 })).toBe('updated');

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'GET',
      path: PATH,
      responseType: 'blob',
      skipUnauthorizedHandler: true,
    });
    expect(calls[0]?.headers).toBeUndefined();
    const row = await db.voicePhrases.get(VOICE_PHRASES_KEY);
    expect(row).toMatchObject({
      etag: '"voicephrases-7-abcdef12"',
      fetchedAt: new Date(T0).toISOString(),
      checkedAt: new Date(T0).toISOString(),
    });
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
  });

  it('does not ask again within the hour, unless forced (a wake session starts)', async () => {
    await seed(7, '"t7"');
    const { api, calls } = fakeApi(() => notModified({ ETag: '"t7"' }));

    expect(await refreshVoicePhrases(db, api, { now: T0 + VOICE_PHRASES_CHECK_MS - 1 })).toBe(
      'skipped',
    );
    expect(calls).toHaveLength(0);
    expect(
      await refreshVoicePhrases(db, api, { now: T0 + VOICE_PHRASES_CHECK_MS - 1, force: true }),
    ).toBe('unchanged');
    expect(calls[0]?.headers).toEqual({ 'If-None-Match': '"t7"' });
  });

  it('keeps the copy on a 304 and moves only the check time', async () => {
    await seed(7, '"t7"');
    const later = T0 + VOICE_PHRASES_CHECK_MS + 1;
    const { api } = fakeApi(() => notModified({ ETag: '"t7"' }));

    expect(await refreshVoicePhrases(db, api, { now: later })).toBe('unchanged');

    const row = await db.voicePhrases.get(VOICE_PHRASES_KEY);
    expect(row?.fetchedAt).toBe(new Date(T0).toISOString());
    expect(row?.checkedAt).toBe(new Date(later).toISOString());
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
  });

  it('replaces the copy with a new version, and with version 0 (every phrase off)', async () => {
    await seed(7, '"t7"');
    const later = T0 + VOICE_PHRASES_CHECK_MS + 1;
    const { api } = fakeApi(() => answer(doc(0), '"voicephrases-0-00000000"'));

    expect(await refreshVoicePhrases(db, api, { now: later })).toBe('updated');

    const kept = await readCachedPhraseDocument(db);
    expect(kept?.version).toBe(0);
    expect(usablePhrases(appliedPhrasesOf(kept!, 'pt-BR'))).toBeNull();
  });

  it.each([
    ['not JSON', '{"format":'],
    ['another format', { ...doc(8, [CACA]), format: 'something-else' }],
    ['an unknown schema', { ...doc(8, [CACA]), schema: 2 }],
    ['a language that is not a list', { ...doc(8), languages: { 'pt-BR': {} } }],
    ['a negative version', { ...doc(8, [CACA]), version: -1 }],
    ['an empty body', ''],
  ])('ignores %s and keeps the last good copy', async (_, body) => {
    await seed(7, '"t7"');
    const later = T0 + VOICE_PHRASES_CHECK_MS + 1;
    const { api } = fakeApi(() => answer(body, '"t8"'));

    expect(await refreshVoicePhrases(db, api, { now: later })).toBe('unsupported');

    const row = await db.voicePhrases.get(VOICE_PHRASES_KEY);
    expect(row?.etag).toBe('"t7"');
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
    // Asked again only after the hour (no hammering of a server that sends a bad document).
    const { api: again, calls } = fakeApi(() => answer(doc(9, [CACA])));
    expect(await refreshVoicePhrases(db, again, { now: later + 1 })).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  it('refuses a document over 256 KiB unread', async () => {
    await seed(7, '"t7"');
    const huge = JSON.stringify({
      ...doc(8, [CACA]),
      padding: 'x'.repeat(PHRASE_LIMITS.phoneDocumentBytes),
    });
    const { api } = fakeApi(() => answer(huge, '"t8"'));

    expect(await refreshVoicePhrases(db, api, { now: T0 + VOICE_PHRASES_CHECK_MS + 1 })).toBe(
      'unsupported',
    );
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
  });

  it('stores nothing from a bad document when there is no copy yet', async () => {
    const { api } = fakeApi(() => answer({ ...doc(8), schema: 3 }));

    expect(await refreshVoicePhrases(db, api, { now: T0 })).toBe('unsupported');
    expect(await db.voicePhrases.get(VOICE_PHRASES_KEY)).toBeUndefined();
    expect(await readCachedPhraseDocument(db)).toBeNull();
  });

  it('keeps the copy when the request fails (offline, signed out, a server problem)', async () => {
    await seed(7, '"t7"');
    const { api } = fakeApi(() => {
      throw networkError();
    });

    expect(await refreshVoicePhrases(db, api, { now: T0 + VOICE_PHRASES_CHECK_MS + 1 })).toBe(
      'failed',
    );
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
  });

  it('treats a 304 without a copy as a failure', async () => {
    const { api } = fakeApi(() => notModified());
    expect(await refreshVoicePhrases(db, api, { now: T0 })).toBe('failed');
    expect(await readCachedPhraseDocument(db)).toBeNull();
  });

  it('ignores a stored row that no longer passes the shape check, and asks without its tag', async () => {
    await db.voicePhrases.put({
      key: VOICE_PHRASES_KEY,
      etag: '"bad"',
      document: { format: 'lotties-voice-phrases', schema: 99 },
      fetchedAt: new Date(T0).toISOString(),
      checkedAt: new Date(T0).toISOString(),
    });
    expect(await readCachedPhraseDocument(db)).toBeNull();
    const { api, calls } = fakeApi(() => answer(doc(7, [CACA]), '"t7"'));

    expect(await refreshVoicePhrases(db, api, { now: T0 + 1 })).toBe('updated');
    expect(calls[0]?.headers).toBeUndefined();
    expect((await readCachedPhraseDocument(db))?.version).toBe(7);
  });

  it('shares one request between calls made while it runs', async () => {
    const { api, calls } = fakeApi(() => answer(doc(7, [CACA])));
    const [a, b] = await Promise.all([
      refreshVoicePhrases(db, api, { now: T0 }),
      refreshVoicePhrases(db, api, { now: T0 }),
    ]);
    expect([a, b]).toEqual(['updated', 'updated']);
    expect(calls).toHaveLength(1);
  });
});

describe('the applied list', () => {
  it('keeps what this build accepts and memoizes per version and entries', async () => {
    await seed(7, '"t7"');
    const document = (await readCachedPhraseDocument(db))!;
    const applied = appliedPhrasesOf(document, 'pt-BR');
    expect(applied.entries.map((e) => e.phrase)).toEqual(['fralda de caca']);
    expect(appliedPhrasesOf(document, 'pt-BR')).toBe(applied);
    expect(appliedPhrasesOf({ ...document }, 'pt-BR')).toBe(applied);
    expect(usablePhrases(applied)).toBe(applied);
    expect(usablePhrases(appliedPhrasesOf(document, 'en'))).toBeNull();
  });

  it('drops an unknown intent and a medicine intent, keeping the rest', () => {
    const applied = appliedPhrasesOf(
      doc(5, [
        CACA,
        { ...CACA, id: 'e2', phrase: 'dei o xaropinho', intent: 'log_medication', slots: {} },
        { ...CACA, id: 'e3', phrase: 'fralda de cocozinho', intent: 'brand_new_intent' },
      ]) as never,
      'pt-BR',
    );
    expect(applied.entries.map((e) => e.id)).toEqual(['e1']);
    expect(applied.dropped.map((d) => d.code)).toEqual(['intent', 'intent']);
  });

  it('loads the cached list, asking first when told to, and never throws', async () => {
    const { api, calls } = fakeApi(() => answer(doc(7, [CACA])));
    expect(await loadAppliedPhrases(db, null, 'pt-BR')).toBeNull();
    const loaded = await loadAppliedPhrases(db, api, 'pt-BR', { refresh: true, now: T0 });
    expect(calls).toHaveLength(1);
    expect(loaded?.version).toBe(7);
    expect(loaded?.entries).toHaveLength(1);
    await db.delete();
    expect(await loadAppliedPhrases(db, null, 'pt-BR')).toBeNull();
    db = testDatabase();
  });

  it('does not wait longer than told for a slow server, and the copy serves', async () => {
    await seed(7, '"t7"');
    let release: () => void = () => undefined;
    const { api } = fakeApi(
      () =>
        new Promise((resolve) => {
          release = () => resolve(answer(doc(8, [CACA]), '"t8"'));
        }),
    );
    const loaded = await loadAppliedPhrases(db, api, 'pt-BR', { refresh: true, waitMs: 5 });
    expect(loaded?.version).toBe(7);
    release();
    await settleSync();
  });
});

describe('voicePhrasesFetched', () => {
  it('fetches only in the phone apps of a build with hands-free', () => {
    expect(voicePhrasesFetched(true, true)).toBe(true);
    expect(voicePhrasesFetched(true, false)).toBe(false);
    expect(voicePhrasesFetched(false, true)).toBe(false);
  });
});
