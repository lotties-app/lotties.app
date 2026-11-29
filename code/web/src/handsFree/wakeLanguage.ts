import { recognizerTag } from '../platform/speechLocale';
import { commandGrammar, type WakeCommandGrammar } from './commandGrammar';
import {
  isWakeLanguage,
  WAKE_CONFIGS,
  WAKE_MODELS,
  wakeModelPath,
  type WakeConfig,
  type WakeLanguage,
  type WakeModel,
} from './wakeConfig';

/*
 * How a host (the web host T4, the Android service through it, the iOS host later) picks the wake word data of a
 * language (docs/design/51-wake-word.md section 15.5): the app's language gives the wake language; the wake language
 * gives the wake config (wake phrases, garbage, yes/no words, thresholds), the model pin and where it is served, the
 * stage 2 command grammar, and the tag the phone's own recogniser and voice are asked for. One language per session:
 * the person changes the app's language, the host stops and starts the session again with the other data. Pure apart
 * from the default device language list.
 */

/**
 * The wake language of an app language or language tag: "pt-BR" is pt-BR (never another Portuguese, as the
 * recogniser rule of platform/speechLocale.ts), every English tag is "en"; anything else has no wake mode (null).
 */
export function wakeLanguageFor(appLocale: string): WakeLanguage | null {
  if (isWakeLanguage(appLocale)) return appLocale;
  const primary = appLocale.trim().split(/[-_]/)[0]?.toLowerCase();
  if (primary === 'en') return 'en';
  return appLocale.trim().toLowerCase().replace('_', '-') === 'pt-br' ? 'pt-BR' : null;
}

/** Everything a host hands native for one language (`WakeStartOptions`, design 51 sections 3.6 and 15.5). */
export interface WakeLanguageData {
  language: WakeLanguage;
  /** What the person says (for the explainer and the notification copy); never a grammar word. */
  spokenWakeWord: string;
  config: WakeConfig;
  model: WakeModel;
  /** Where the web image serves the model; null while it is not pinned (then there is no wake mode in it). */
  modelPath: string | null;
  /** `WakeStartOptions.commandGrammar` for the Vosk stage 2. */
  commandGrammar: WakeCommandGrammar;
  /**
   * The tag for the phone's own recogniser (stage 2 on Android 13+) and for the spoken answers: "pt-BR", or English
   * with the region the person uses ("en-GB"), else "en-US" (platform/speechLocale.ts `recognizerTag`).
   */
  recognizerTag: string;
}

/** The wake data of `language`; `deviceLanguages` picks the English region (the navigator's list by default). */
export function wakeLanguageData(
  language: WakeLanguage,
  deviceLanguages?: readonly string[],
): WakeLanguageData {
  const config = WAKE_CONFIGS[language];
  const model = WAKE_MODELS[language];
  return {
    language,
    spokenWakeWord: config.spokenWakeWord,
    config,
    model,
    modelPath: wakeModelPath(model),
    commandGrammar: commandGrammar(language),
    recognizerTag:
      deviceLanguages === undefined
        ? recognizerTag(language)
        : recognizerTag(language, deviceLanguages),
  };
}
