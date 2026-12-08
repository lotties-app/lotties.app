import { DEFAULT_LOCALE } from './config';
import { i18n } from './i18n';

/**
 * Looks up a catalog entry whose path is built from server-provided keys (event type, field and
 * option keys, problem codes). Only own properties count, so a key such as `constructor` never
 * resolves to an inherited member. Falls back to the English catalog, then to `undefined`.
 */
export function catalogText(...path: string[]): string | undefined {
  return catalogTextIn(i18n.language, ...path);
}

/** Same lookup in `language` (a loaded catalog) instead of the active one, falling back to English. */
export function catalogTextIn(language: string, ...path: string[]): string | undefined {
  for (const candidate of new Set([language, DEFAULT_LOCALE])) {
    let node: unknown = i18n.getResourceBundle(candidate, 'translation');
    for (const segment of path) {
      if (typeof node !== 'object' || node === null || !Object.hasOwn(node, segment)) {
        node = undefined;
        break;
      }
      node = (node as Record<string, unknown>)[segment];
    }
    if (typeof node === 'string') return node;
  }
  return undefined;
}

/** Same lookup, but renders the entry with interpolation values (in `language`, by default the active one). */
export function renderCatalogText(
  path: string[],
  values: Record<string, unknown> = {},
  language: string = i18n.language,
): string | undefined {
  const raw = catalogTextIn(language, ...path);
  if (raw === undefined) return undefined;
  return raw.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : '',
  );
}
