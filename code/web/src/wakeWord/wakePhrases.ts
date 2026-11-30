import { WAKE_CONFIGS, type WakeLanguage } from '../handsFree/wakeConfig';

/*
 * The words of a wake language the screens quote (data, not copy: they come from the wake config, so a tuning change
 * shows everywhere): what the person says to wake the phone ("lótis", "Lotties"), the first yes word ("sim", "yes")
 * and the stop phrase ("pare de ouvir", "stop listening", the first of the parser's own, handsFree/wakeLexicon.ts).
 * Shown, never spoken by the app.
 */

const STOP_PHRASE: Readonly<Record<WakeLanguage, string>> = {
  'pt-BR': 'pare de ouvir',
  en: 'stop listening',
};

export interface WakePhrases {
  word: string;
  yes: string;
  stop: string;
}

export function wakePhrases(language: WakeLanguage): WakePhrases {
  const config = WAKE_CONFIGS[language];
  const spoken = config.spokenWakeWord;
  return {
    // The English model writes it in lower case; the app's name is written "Lotties".
    word: language === 'en' ? spoken.charAt(0).toUpperCase() + spoken.slice(1) : spoken,
    yes: config.confirm.yes[0] ?? '',
    stop: STOP_PHRASE[language],
  };
}
