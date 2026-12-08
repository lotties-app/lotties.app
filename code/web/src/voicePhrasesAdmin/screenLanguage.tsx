import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import i18next, { type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { Box } from '@mui/material';
import { ThemeProvider, type Theme } from '@mui/material/styles';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '../i18n/config';
import { i18n as appI18n, isLocaleLoaded, loadLocale, muiLocaleFor } from '../i18n/i18n';
import { LocaleContext } from '../i18n/LocaleContext';
import { useLocale } from '../i18n/useLocale';
import { ScreenLanguageContext, type ScreenLanguageApi } from './screenLanguageContext';

/*
 * The voice phrases screen's own language (owner decision 2026-12-08): the switch that picks which phrases are shown
 * also picks the language the whole screen is shown in, overriding the app's language preference on this screen only.
 * The screen gets its own i18next instance (fed from the app's loaded catalogs), its own LocaleContext value, MUI's
 * strings of that language and a `lang` attribute, also on its dialogs and menus (portals). The app's instance, its
 * stored preference and `<html lang>` are never touched: leaving the screen leaves the app as it was.
 */

function appCatalog(locale: Locale) {
  return { translation: appI18n.getResourceBundle(locale, 'translation') as object };
}

/** A separate i18next instance with the app's loaded catalogs, in `language`. */
function createScreenI18n(language: Locale): I18n {
  const loaded = LOCALES.map(({ code }) => code).filter(isLocaleLoaded);
  const scoped = i18next.createInstance();
  void scoped.init({
    resources: Object.fromEntries(loaded.map((code) => [code, appCatalog(code)])),
    lng: language,
    fallbackLng: DEFAULT_LOCALE,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    initAsync: false,
  });
  return scoped;
}

type Components = Record<string, { defaultProps?: object } & Record<string, unknown>>;

/** `components` without the default props a localization set (MUI's English is the absence of them). */
function withoutDefaults(
  components: object | undefined,
  localization: object | undefined,
): Components {
  const result: Components = { ...(components as Components | undefined) };
  for (const [name, value] of Object.entries((localization ?? {}) as Components)) {
    const current = result[name];
    if (!current?.defaultProps) continue;
    const defaultProps = Object.fromEntries(
      Object.entries(current.defaultProps).filter(
        ([prop]) => !Object.hasOwn(value.defaultProps ?? {}, prop),
      ),
    );
    result[name] = { ...current, defaultProps };
  }
  return result;
}

function mergeComponents(...layers: (object | undefined)[]): Theme['components'] {
  const merged: Components = {};
  for (const layer of layers) {
    for (const [name, value] of Object.entries((layer ?? {}) as Components)) {
      const before = merged[name];
      merged[name] = {
        ...before,
        ...value,
        defaultProps: { ...before?.defaultProps, ...value.defaultProps },
      };
    }
  }
  return merged as Theme['components'];
}

/**
 * The app's theme with MUI's own strings in the screen's language instead of the app's (English has none: MUI's
 * defaults) and `lang` on the dialogs and popovers (menus, selects), which render outside the screen's element.
 */
function screenTheme(language: Locale, appLanguage: Locale) {
  const portals = {
    MuiDialog: { defaultProps: { lang: language } },
    MuiPopover: { defaultProps: { lang: language } },
  };
  const app = muiLocaleFor(appLanguage)?.components;
  const own = muiLocaleFor(language)?.components;
  return (outer: Theme): Theme => ({
    ...outer,
    components: mergeComponents(withoutDefaults(outer.components, app), own, portals),
  });
}

/** Owns the screen's language: starts on the app's current language, switches once the chosen catalog is loaded. */
export function VoicePhrasesLanguage({ children }: { children: ReactNode }) {
  const app = useLocale();
  const [scoped] = useState(() => createScreenI18n(app.locale));
  const [shown, setShown] = useState<Locale>(app.locale);
  const [choice, setChoice] = useState<Locale>(app.locale);
  const latest = useRef<Locale>(app.locale);

  // Fetches the other languages' catalogs ahead (into the app's store, never activated there), so a switch is instant.
  useEffect(() => {
    for (const { code } of LOCALES) loadLocale(code).catch(() => {});
  }, []);

  const api = useMemo<ScreenLanguageApi>(
    () => ({
      language: shown,
      choice,
      choose: (next) => {
        latest.current = next;
        setChoice(next);
        loadLocale(next).then(
          () => {
            if (latest.current !== next) return;
            if (!scoped.hasResourceBundle(next, 'translation')) {
              scoped.addResourceBundle(next, 'translation', appCatalog(next).translation);
            }
            void scoped.changeLanguage(next);
            setShown(next);
          },
          () => {
            // The catalog could not be fetched: the switch goes back to the language still shown.
            if (latest.current !== next) return;
            latest.current = scoped.language as Locale;
            setChoice(scoped.language as Locale);
          },
        );
      },
    }),
    [shown, choice, scoped],
  );
  const locale = useMemo(() => ({ ...app, locale: shown }), [app, shown]);
  const theme = useMemo(() => screenTheme(shown, app.locale), [shown, app.locale]);

  return (
    <ScreenLanguageContext value={api}>
      <LocaleContext value={locale}>
        <I18nextProvider i18n={scoped}>
          <ThemeProvider theme={theme}>
            <Box lang={shown} sx={{ display: 'contents' }}>
              {children}
            </Box>
          </ThemeProvider>
        </I18nextProvider>
      </LocaleContext>
    </ScreenLanguageContext>
  );
}
