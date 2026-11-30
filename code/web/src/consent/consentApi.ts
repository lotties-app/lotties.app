import type { ApiClient } from '../api/apiClient';
import { API_PREFIX } from '../sync/contract';

/*
 * The consent routes (docs/design/38-consent-and-terms.md section 4): any signed-in user of any role, open even to a person who has
 * not consented yet. `GET /me/consents`, `PUT /me/consents/core` and `PUT /me/consents/optional/{push|alexa|mcp|byo_database|wake_word}`.
 */

export type ConsentCapacity = 'guardian' | 'authorised';
export const CONSENT_CAPACITIES: readonly ConsentCapacity[] = ['guardian', 'authorised'];

/**
 * Optional consents. `byo_database` (using one's own database, docs/design/47-bring-your-own-database.md section 10) is recorded by
 * the setup wizard before the first save; the API answers it as `optional.byoDatabase`. It is not listed in Settings > Privacy and
 * data yet (its wording and versions are a separate change). `wake_word` (listening for "lótis" / "Lotties",
 * docs/design/51-wake-word.md section 7) is recorded when the person turns that mode on or off in its own settings, in
 * the builds that have it (VITE_WAKE_WORD); the API answers it as `optional.wakeWord`; not listed either.
 */
export type OptionalConsentKind = 'push' | 'alexa' | 'mcp' | 'byo_database' | 'wake_word';
/** The optional consents Settings > Privacy and data lists. */
export type ListedOptionalConsentKind = Exclude<OptionalConsentKind, 'byo_database' | 'wake_word'>;
export const OPTIONAL_CONSENT_KINDS: readonly ListedOptionalConsentKind[] = [
  'push',
  'alexa',
  'mcp',
];
const ALL_OPTIONAL_CONSENT_KINDS: readonly OptionalConsentKind[] = [
  ...OPTIONAL_CONSENT_KINDS,
  'byo_database',
  'wake_word',
];

export interface ConsentState {
  /** `true` while in force; `false` for an optional consent turned off. */
  accepted: boolean;
  version: string;
  acceptedAt: string;
  capacity: ConsentCapacity | null;
  locale: string;
  withdrawnAt: string | null;
}

export interface ConsentsView {
  currentVersion: string;
  termsVersion: string;
  privacyPolicyVersion: string;
  core: ConsentState | null;
  optional: Record<ListedOptionalConsentKind, ConsentState | null> & {
    byoDatabase?: ConsentState | null;
    wakeWord?: ConsentState | null;
  };
  requiresAcceptance: boolean;
  /** The current version when only minor changes came since the accepted one (a notice), else `null`. */
  minorChangeSince: string | null;
  /**
   * The oldest version the server still accepts (its newest material entry; docs/design/38-consent-and-terms.md section 11). Absent
   * from an API older than that field.
   */
  minimumVersion?: string | null;
}

/** The TanStack Query key of the person's consent records (Settings > Privacy and data). */
export const CONSENTS_QUERY_KEY = ['consents'] as const;

const base = `${API_PREFIX}/me/consents`;

export const isOptionalConsentKind = (value: unknown): value is OptionalConsentKind =>
  typeof value === 'string' && (ALL_OPTIONAL_CONSENT_KINDS as readonly string[]).includes(value);

export const isConsentCapacity = (value: unknown): value is ConsentCapacity =>
  typeof value === 'string' && (CONSENT_CAPACITIES as readonly string[]).includes(value);

export function getConsents(api: ApiClient): Promise<ConsentsView> {
  return api.request<ConsentsView>(base);
}

/** Records the core consent for `version` (the one the person read); 409 `consent_version_outdated` when it is not the current one. */
export function acceptCoreConsent(
  api: ApiClient,
  version: string,
  capacity: ConsentCapacity,
  locale: string,
): Promise<ConsentsView> {
  return api.request<ConsentsView>(`${base}/core`, {
    method: 'PUT',
    body: { version, capacity, locale },
  });
}

export function setOptionalConsent(
  api: ApiClient,
  kind: OptionalConsentKind,
  granted: boolean,
  locale: string,
): Promise<ConsentsView> {
  return api.request<ConsentsView>(`${base}/optional/${kind}`, {
    method: 'PUT',
    body: { granted, locale },
  });
}
