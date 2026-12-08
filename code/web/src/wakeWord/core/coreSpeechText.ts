import enCore from '../../i18n/locales/en/wakeCore.json';
import enWake from '../../i18n/locales/en/wakeWord.json';
import ptCore from '../../i18n/locales/pt-BR/wakeCore.json';
import ptWake from '../../i18n/locales/pt-BR/wakeWord.json';
import type { WakeLanguage } from '../../handsFree/wakeConfig';
import type { SpeechText } from '../wakeSpeech';

/*
 * The words of the wake sentences inside the iOS core (docs/design/51-wake-word.md section 17, D3): the same catalog
 * subtrees the page reads (`wakeWord.speech` and `wakeCore.speech`, en and pt-BR), with a small `t` that does what
 * i18next does for them (a dotted key, `{{x}}` filled in, `count` choosing `_one` / `_other` by the CLDR integer rules
 * of English and Portuguese, English as the fallback), and the time, relative time and number written out by hand for
 * the two languages, because the core may not use `Intl` (JavaScriptCore's may differ from the browser's).
 * wakeSpeech.test.ts renders every sentence with this and with the page's backend and requires the same text.
 */

type Tree = { readonly [key: string]: string | Tree };

const RESOURCES: Readonly<Record<WakeLanguage, Tree>> = {
  en: { wakeWord: { speech: enWake.wakeWord.speech }, wakeCore: enCore.wakeCore },
  'pt-BR': { wakeWord: { speech: ptWake.wakeWord.speech }, wakeCore: ptCore.wakeCore },
};

function lookup(tree: Tree, key: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of key.split('.')) {
    if (node === undefined || typeof node === 'string' || !Object.hasOwn(node, part)) {
      return undefined;
    }
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** CLDR plural category: English "one" is exactly 1; Portuguese "one" is an integer part of 0 or 1. */
export function pluralOf(language: WakeLanguage, count: number): 'one' | 'other' {
  const n = Math.abs(count);
  if (language === 'pt-BR') return Math.trunc(n) <= 1 ? 'one' : 'other';
  return n === 1 ? 'one' : 'other';
}

function interpolate(template: string, values: Record<string, unknown>): string {
  return template.replace(/\{\{([^{}]+)\}\}/g, (match, name: string) => {
    const key = name.trim();
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    // i18next leaves a placeholder without a value as it is.
    return value === undefined ? match : String(value);
  });
}

function translate(key: string, options: { lng: WakeLanguage } & Record<string, unknown>): string {
  const count = options.count;
  const languages: WakeLanguage[] = options.lng === 'en' ? ['en'] : [options.lng, 'en'];
  for (const language of languages) {
    const keys = typeof count === 'number' ? [`${key}_${pluralOf(language, count)}`, key] : [key];
    for (const candidate of keys) {
      const found = lookup(RESOURCES[language], candidate);
      if (found !== undefined) return interpolate(found, options);
    }
  }
  return key;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** "09:05": the local time, 24-hour (the JSContext and the WebView read the same device time zone). */
function time(iso: string): string {
  const at = new Date(Date.parse(iso));
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

/** An integer with the language's grouping ("1,500" in English, "1.500" in Brazilian Portuguese). */
function grouped(n: number, language: WakeLanguage): string {
  const digits = String(Math.trunc(Math.abs(n)));
  if (digits.length < 4) return digits;
  const separator = language === 'pt-BR' ? '.' : ',';
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += separator;
    out += digits[i];
  }
  return out;
}

type RelativeUnit = 'minute' | 'hour' | 'day';

const EN_UNITS: Record<RelativeUnit, [string, string]> = {
  minute: ['minute', 'minutes'],
  hour: ['hour', 'hours'],
  day: ['day', 'days'],
};
const PT_UNITS: Record<RelativeUnit, [string, string]> = {
  minute: ['minuto', 'minutos'],
  hour: ['hora', 'horas'],
  day: ['dia', 'dias'],
};
/** The words `Intl.RelativeTimeFormat` uses with `numeric: 'auto'` instead of a number. */
const EN_AUTO: Record<RelativeUnit, Record<number, string>> = {
  minute: { 0: 'this minute' },
  hour: { 0: 'this hour' },
  day: { [-1]: 'yesterday', 0: 'today', 1: 'tomorrow' },
};
const PT_AUTO: Record<RelativeUnit, Record<number, string>> = {
  minute: { 0: 'este minuto' },
  hour: { 0: 'esta hora' },
  day: { [-2]: 'anteontem', [-1]: 'ontem', 0: 'hoje', 1: 'amanhã', 2: 'depois de amanhã' },
};

function relativeIn(value: number, unit: RelativeUnit, language: WakeLanguage): string {
  const v = value === 0 ? 0 : value;
  const auto = (language === 'pt-BR' ? PT_AUTO : EN_AUTO)[unit];
  if (Object.hasOwn(auto, v)) return auto[v];
  const [one, other] = (language === 'pt-BR' ? PT_UNITS : EN_UNITS)[unit];
  const word = pluralOf(language, v) === 'one' ? one : other;
  const amount = `${grouped(v, language)} ${word}`;
  if (language === 'pt-BR') return v < 0 ? `há ${amount}` : `em ${amount}`;
  return v < 0 ? `${amount} ago` : `in ${amount}`;
}

/** As i18n/format.ts `formatRelative`: minutes under an hour, hours under a day, else days. */
function relative(targetMs: number, nowMs: number, language: WakeLanguage): string {
  const minutes = Math.round((targetMs - nowMs) / 60_000);
  if (Math.abs(minutes) < 60) return relativeIn(minutes, 'minute', language);
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relativeIn(hours, 'hour', language);
  return relativeIn(Math.round((targetMs - nowMs) / 86_400_000), 'day', language);
}

/**
 * At most `digits` decimals, no grouping, the language's decimal mark. Rounded as ICU's `Intl.NumberFormat` rounds:
 * half away from zero on the shortest decimal that reads back as the number ("4.05" to one decimal is "4.1", where
 * `toFixed` gives "4.0" because the double is a hair below 4.05).
 */
function number(value: number, language: WakeLanguage, digits: number): string {
  const shortest = String(Math.abs(value));
  let text: string;
  if (/e/i.test(shortest) || !Number.isFinite(value)) {
    text = Math.abs(value).toFixed(digits);
  } else {
    const [whole, fraction = ''] = shortest.split('.');
    if (fraction.length <= digits) {
      text = fraction === '' ? whole : `${whole}.${fraction}`;
    } else {
      const kept = (whole + fraction.slice(0, digits)).split('').map(Number);
      if (fraction.charCodeAt(digits) - 48 >= 5) {
        let at = kept.length - 1;
        while (at >= 0 && kept[at] === 9) {
          kept[at] = 0;
          at -= 1;
        }
        if (at < 0) kept.unshift(1);
        else kept[at] += 1;
      }
      const cut = kept.length - digits;
      const head = kept.slice(0, cut).join('') || '0';
      const tail = kept.slice(cut).join('');
      text = tail === '' ? head : `${head}.${tail}`;
    }
  }
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  if (value < 0 || Object.is(value, -0)) text = `-${text}`;
  return language === 'pt-BR' ? text.replace('.', ',') : text;
}

export const coreSpeechText: SpeechText = {
  t: translate,
  time: (iso) => time(iso),
  relative,
  number,
};
