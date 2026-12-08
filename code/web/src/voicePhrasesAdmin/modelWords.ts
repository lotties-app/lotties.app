import { useQueries } from '@tanstack/react-query';
import { WAKE_MODELS, wakeModelPath } from '../handsFree/wakeConfig';
import type { ModelWords } from './browserCheck';
import { PHRASE_LANGUAGES, type PhraseLanguage } from './voicePhrasesApi';

/*
 * The pinned speech model's word list (docs/design/53-voice-synonym-catalog.md section 5.4): written next to the model's
 * zip when the web image is built with the model (`/models/wake/<name>-<sha12>.words.txt`, UTF-8, one word per line).
 * Where no model is hosted (dev, an image built without `WAKE_MODEL=true`) the file is a 404 and the screen says the
 * vocabulary was not checked. A static file of this site: fetched without the API client, read lazily, kept in memory.
 */

/** The list's path for a language, from the app's base URL; null while the language's model is not pinned. */
export function modelWordsPath(
  language: PhraseLanguage,
  base = import.meta.env.BASE_URL,
): string | null {
  const zip = wakeModelPath(WAKE_MODELS[language]);
  if (zip === null) return null;
  const root = base.endsWith('/') ? base : `${base}/`;
  return `${root}${zip.replace(/\.zip$/, '.words.txt')}`;
}

/** The words of the file's text (NFC, as the grammar spells them). */
export function parseModelWords(text: string): ReadonlySet<string> {
  return new Set(
    text
      .split('\n')
      .map((line) => line.trim().normalize('NFC'))
      .filter(Boolean),
  );
}

/** One language's list: `missing` on a 404 or anything that is not a word list (an HTML page). */
export async function fetchModelWords(
  path: string | null,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<ModelWords> {
  if (path === null) return 'missing';
  const response = await fetchImpl(path, { signal, headers: { Accept: 'text/plain' } });
  if (response.status === 404) return 'missing';
  if (!response.ok) return 'failed';
  if ((response.headers.get('Content-Type') ?? '').includes('html')) return 'missing';
  const text = await response.text();
  if (text.trimStart().startsWith('<')) return 'missing';
  const words = parseModelWords(text);
  return words.size > 0 ? words : 'missing';
}

/** Both languages' lists, asked once per page load; a failure is `failed`, never an error of the page. */
export function useModelWords(): Readonly<Record<PhraseLanguage, ModelWords>> {
  const results = useQueries({
    queries: PHRASE_LANGUAGES.map((language) => ({
      queryKey: ['voicePhrasesAdmin', 'modelWords', language],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return await fetchModelWords(modelWordsPath(language), globalThis.fetch, signal);
        } catch {
          return 'failed' as const;
        }
      },
      staleTime: Infinity,
      gcTime: Infinity,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  return {
    'pt-BR': results[0].data ?? 'loading',
    en: results[1].data ?? 'loading',
  };
}
