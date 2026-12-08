import { useContext, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ApiClientContext } from '../../api/ApiClientContext';
import { useDatabase } from '../../db/DatabaseContext';
import { isNativeApp } from '../../platform/nativeApp';
import { useOnline } from '../../sync/useOnline';
import type { SpeechLocale } from '../numberWords';
import {
  appliedPhrasesOf,
  readCachedPhraseDocument,
  refreshVoicePhrases,
  usablePhrases,
  voicePhrasesFetched,
} from './phraseCache';
import type { AppliedPhrases } from './phraseReading';

/**
 * The voice phrases tap and speak reads with (docs/design/53-voice-synonym-catalog.md section 5.1): the copy kept on
 * the phone, checked by this build for `locale`, refreshed at most hourly while online in the phone apps of a build
 * with hands-free (never fetched by the web app). Null while it loads, without a copy, or when nothing was kept: the
 * built-in parser alone then reads.
 */
export function useVoicePhrases(locale: SpeechLocale): AppliedPhrases | null {
  const db = useDatabase();
  const api = useContext(ApiClientContext);
  const online = useOnline();
  const fetched = voicePhrasesFetched(import.meta.env.VITE_VOICE_LAB === 'true', isNativeApp());
  const document = useLiveQuery(() => readCachedPhraseDocument(db), [db]);

  useEffect(() => {
    if (!fetched || !api || !online) return;
    // Fire and forget: the store may close under it (unmount, sign-out); the next mount refreshes again.
    refreshVoicePhrases(db, api).catch(() => undefined);
  }, [fetched, db, api, online]);

  return useMemo(
    () => (document ? usablePhrases(appliedPhrasesOf(document, locale)) : null),
    [document, locale],
  );
}
