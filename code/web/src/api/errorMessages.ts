import { EventCommandError } from '../db/errors';
import { InvalidMedicationError } from '../db/medicationCommands';
import { renderCatalogText } from '../i18n/catalog';
import type { Locale } from '../i18n/config';
import { t } from '../i18n/i18n';
import { ApiError } from './ApiError';
import { getOwn } from '../util/ownProperty';

/** Per-screen wording for a problem `code`, evaluated when the message is built. */
export type ErrorOverrides = Record<string, () => string>;

/** `lng` renders in that (loaded) language instead of the active one; the same for the functions below. */
export const offlineMessage = (lng?: Locale) => t('errors.offline', { lng });

const LOCAL_ERRORS = {
  EventNotFoundError: (lng?: Locale) => t('errors.local.eventNotFound', { lng }),
  EventDeletedError: (lng?: Locale) => t('errors.local.eventDeleted', { lng }),
  EventAlreadyStoppedError: (lng?: Locale) => t('errors.local.eventNotRunning', { lng }),
  InvalidEventTimeRangeError: (lng?: Locale) => t('errors.local.invalidTimeRange', { lng }),
} satisfies Record<string, (lng?: Locale) => string>;

/** Wording for failures raised by local (Dexie) commands; `null` when the error is not one. */
function describeLocalError(error: unknown, lng?: Locale): string | null {
  if (error instanceof EventCommandError) {
    return getOwn(LOCAL_ERRORS, error.name)?.(lng) ?? t('errors.generic', { lng });
  }
  if (error instanceof InvalidMedicationError) {
    return error.code === 'gone'
      ? t('errors.local.medicationGone', { lng })
      : t('errors.local.medicationNameRequired', { lng });
  }
  return null;
}

/**
 * A user-facing sentence for a failed operation: the API problem `code` (catalog `errors.<code>`),
 * then the HTTP status, then network and local failures. Server `detail` text is never shown.
 */
export function describeApiError(
  error: unknown,
  overrides: ErrorOverrides = {},
  lng?: Locale,
): string {
  if (error instanceof ApiError) {
    const override = error.code ? getOwn(overrides, error.code) : undefined;
    if (override) return override();
    const known = error.code
      ? renderCatalogText(['errors', error.code], { ...error.problem }, lng)
      : undefined;
    if (known) return known;
    if (error.status === 429) return t('errors.tooManyRequests', { lng });
    if (error.status === 413) return t('errors.tooLarge', { lng });
    if (error.status === 403) return t('errors.forbidden', { lng });
    return t('errors.serverUnavailable', { lng });
  }
  if (error instanceof TypeError) return offlineMessage(lng);
  return describeLocalError(error, lng) ?? t('errors.generic', { lng });
}
