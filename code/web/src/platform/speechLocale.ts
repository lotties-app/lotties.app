/*
 * The language tag the phone's recogniser is asked for (platform/speech.ts). The parser speaks in two languages,
 * 'pt-BR' and 'en' (voice/numberWords.ts `SpeechLocale`), but recognisers name a language with its region: Android 13+
 * matches the tag exactly against its installed on-device languages and iOS against its supported locales, so a bare
 * "en" is refused on both. English gets the region the person uses (the first English tag with a region in the
 * device's language list, `en-GB`, `en-AU`...), else `en-US`; the native plugins then fall back, within English only,
 * to an English variant the phone has (LottiesSpeechPlugin `SpeechCodes.resolveLanguage` / `SpeechLocaleMatch`).
 * Portuguese stays `pt-BR`: never another Portuguese. Pure apart from the default argument.
 */

const REGION_TAG = /^([a-z]{2,3})[-_]([a-z]{2}|\d{3})$/i;

const deviceLanguages = (): readonly string[] =>
  typeof navigator !== 'undefined' && Array.isArray(navigator.languages) ? navigator.languages : [];

/** `locale` (the parser's) as the recogniser's tag, given the device's language list, best first. */
export function recognizerTag(
  locale: string,
  languages: readonly string[] = deviceLanguages(),
): string {
  if (locale !== 'en') return locale;
  for (const tag of languages) {
    const match = REGION_TAG.exec(tag.trim());
    if (match && match[1].toLowerCase() === 'en') return `en-${match[2].toUpperCase()}`;
  }
  return 'en-US';
}
