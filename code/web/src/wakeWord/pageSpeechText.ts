import { formatRelative, formatTime } from '../i18n/format';
import { t } from '../i18n/i18n';
import type { SpeechText } from './wakeSpeech';

/*
 * The page's words for the wake sentences (wakeSpeech.ts, docs/design/51-wake-word.md section 17, D3): the app's
 * i18next catalogs and the browser's Intl, exactly as the Android host spoke before the text backend became
 * injectable. The iOS core uses core/coreSpeechText.ts instead; wakeSpeech.test.ts requires both to give the same text.
 */

const numberFormats = new Map<string, Intl.NumberFormat>();

export const pageSpeechText: SpeechText = {
  t: (key, options) => t(key as never, options as never) as unknown as string,
  time: (iso, language) => formatTime(iso, language),
  relative: (targetMs, nowMs, language) => formatRelative(targetMs, nowMs, language),
  number: (value, language, digits) => {
    const key = `${language}|${digits}`;
    let format = numberFormats.get(key);
    if (!format) {
      format = new Intl.NumberFormat(language, {
        maximumFractionDigits: digits,
        useGrouping: false,
      });
      numberFormats.set(key, format);
    }
    return format.format(value);
  },
};
