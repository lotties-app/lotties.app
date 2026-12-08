import { createContext, use } from 'react';
import { useLocale } from '../i18n/useLocale';
import type { PhraseLanguage } from './voicePhrasesApi';

/* The voice phrases screen's own language (screenLanguage.tsx), read by every part of the screen. */

export interface ScreenLanguageApi {
  /** The language the screen is shown in (its catalog is loaded). */
  language: PhraseLanguage;
  /** The switch's value: the language chosen, possibly still loading. */
  choice: PhraseLanguage;
  choose: (next: PhraseLanguage) => void;
}

/** Without the provider (isolated tests, previews) the screen follows the app's language and cannot switch. */
export const ScreenLanguageContext = createContext<ScreenLanguageApi | null>(null);

export function useScreenLanguage(): ScreenLanguageApi {
  const { locale } = useLocale();
  return use(ScreenLanguageContext) ?? { language: locale, choice: locale, choose: () => {} };
}
