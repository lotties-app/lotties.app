import type { CuratedId } from '../credits/curatedCredits';
import type { PolicySectionId } from './policyTypes';

/*
 * The data flows the privacy policy must describe, as facts the tests hold the text to
 * (docs/design/33-privacy-audit.md sections 2 and 3). A new data category or a new company that
 * receives data is a conscious change: add it here, describe it in both privacy.<lang>.ts files and in
 * the audit; dataFlows.test.ts fails until the three agree.
 */

/** The rows of the "What we collect and why" table, in order. */
export const DATA_CATEGORY_IDS = [
  'account',
  'consent',
  'babyProfile',
  'records',
  'health',
  'predictionAccuracy',
  'careProviders',
  'doctorProfile',
  'sharing',
  'accessLog',
  'notifications',
  'widgetUpdates',
  'cryMonitor',
  'handsFree',
  'assistants',
  'rest',
  'technical',
  'device',
  'backups',
] as const;
export type DataCategoryId = (typeof DATA_CATEGORY_IDS)[number];

/*
 * Flows that use a device sensor and keep the raw signal on the device (docs/design/33-privacy-audit.md
 * section 12): what the policy must say about each, held by dataFlows.test.ts. A new sensor (camera,
 * location) or a change of what leaves the device is a policy change: add or update it here, in both
 * privacy.<lang>.ts files, the audit and the policy version.
 */
export interface OnDeviceFlow {
  id: 'cryMonitor' | 'handsFree' | 'wakeWord' | 'wakeWordIphone';
  /**
   * `active`: built and offered behind its own consent (the cry monitor, web app only). `experimental`: in the published phone
   * apps as an experimental feature, off until the person turns it on in Settings > Experimental, never in the web app (the
   * hands-free mode, `VITE_VOICE_LAB` in the phone builds only, docs/design/49b-hands-free-logging.md). `notPublic`: built
   * behind build flags no published app sets (the wake word mode: `VITE_WAKE_WORD` and the Android Gradle flag
   * `LOTTIES_WAKE_WORD`, docs/design/51-wake-word.md); the policy says it is not available to the public yet.
   */
  status: 'active' | 'experimental' | 'notPublic';
  /**
   * The permissions it asks for, only when the person chooses to use it (`speechRecognition`: iOS only; `notifications`: the
   * wake word mode, which never listens without its notification).
   */
  permissions: readonly ('microphone' | 'speechRecognition' | 'notifications')[];
  /** Off until the person chooses to use it on a device. */
  trigger: 'optIn';
  defaultOn: false;
  /**
   * Who may start it: the roles that log for the baby (the cry monitor, after a separate consent on the device), or `self`:
   * the person on her own phone, through the Settings switch and then the phone's permission prompt (hands-free; what it then
   * logs follows her role for the baby on screen, as a tap does: a Viewer or a Doctor logs nothing).
   */
  consentBy: readonly ('Owner' | 'Parent' | 'Caregiver')[] | 'self';
  /** The raw signal: analysed on the device only, never recorded, stored or sent (not even to us). */
  rawSignal: { stored: false; sent: false };
  /**
   * Text made from the signal. `none`: the cry monitor makes only a score. `memoryUntilExported`: the recognised text stays in
   * memory (hands-free: on the screen until she leaves it; the wake word mode: parsed and dropped, except in its guided test,
   * where the text of the test's steps is kept in the app's memory only while she turns on its switch); only a guided test's
   * records (fixed test phrases) can leave the phone, in a results file or report she looks at and exports herself (what is
   * said in Speak, or to the wake word outside its guided test, is never exported). `memoryOnly`: parsed in memory and
   * dropped, never shown, kept or exported.
   */
  derivedText: 'none' | 'memoryUntilExported' | 'memoryOnly';
  /**
   * What it saves in the baby's log, synced like any entry. `cryingSpells`: a crying spell marked as detected automatically.
   * `spokenCommands`: the entry a spoken command describes (a bottle, a breastfeed, a sleep, a wake-up, a diaper change), marked
   * `via: handsfree`; the stop, pause or resume of a running timer, someone else's too, that changes only its running state
   * (`updated_via: handsfree` on another origin's entry); and the soft delete of its own last entry ("undo").
   */
  savedEntries: 'cryingSpells' | 'spokenCommands';
  /** The row of "What we collect" that describes it. */
  dataCategory: DataCategoryId;
  /**
   * Where the model runs from. `ownServer`: our own files, run in the page (the cry monitor). `phoneSystem`: the phone's own
   * speech recognition, asked for its on-device mode only (no server engine; refused, never replaced, where the phone cannot).
   * Both, for the wake word mode on Android: our own speech model (downloaded once from our server, run in the app) and, for
   * the command, the phone's on-device recognition where it has one. `insideApp`: our own speech model shipped inside the app
   * itself, nothing downloaded and no phone recognition (the wake word mode on the iPhone, design 51 section 17 D9).
   */
  modelFrom: 'ownServer' | 'phoneSystem' | 'insideApp' | readonly ('ownServer' | 'phoneSystem')[];
  /**
   * When it listens, if not only while its screen is open or after a tap: `background`, from a tap until she stops it,
   * screen locked included, with a notification the whole time (the wake word mode on Android) or the system's microphone
   * indicator (on the iPhone).
   */
  listening?: 'background';
  /**
   * Test counters kept on the device (the wake word mode's listen-only soak, docs/design/51-wake-word.md section 6.4):
   * times, counts, codes, battery and processor readings, never sound or words, per account, until reset, opt-out or
   * sign-out; they leave the phone only in the report she shares herself.
   */
  testCounters?: 'deviceNoSpeech';
  /**
   * Understood commands kept on the device until the app applies them (the wake word mode on the iPhone, design 51 section
   * 17 D4 and D5): `deviceUntilApplied`: a queue file of parsed commands (kind, values, time, never words or sound) that the
   * page logs through the normal sync when Lotties is open, next to a snapshot file with what the commands need of the
   * selected baby's recent entries (never a note), and the list of commands not logged; in the app's own storage, out of
   * backups; deleted at opt-out, sign-out and account switch; kept after an expired session until the same account signs in.
   */
  queuedCommands?: 'deviceUntilApplied';
  /**
   * The person's answers about entries it made ("check by entry", docs/design/51-wake-word.md section 17.10): a list of at most
   * 500 rows on the phone, per account (entry kind, source, whether a "yes" was asked, the verdict, the time; for a "missed"
   * row the platform, language and hour; never words, values, notes, a baby, a person or audio), never synced, never in a
   * backup, never sent on its own. `deviceUntilCleared`: kept until sign-out, an account switch or "Clear results" (not at
   * opt-out); it leaves the phone only in the text report the person shares herself through the system share sheet.
   */
  voiceCheckResults?: 'deviceUntilCleared';
  /**
   * Night mode's notification (the wake word mode on the iPhone, design 51 section 18): with tones only, the sentence the phone
   * did not say is shown as one local notification made on the phone (no push, no server, no recipient), quiet (no sound,
   * passive), replacing the previous one, posted only when notifications are allowed (the iOS permission dialog is shown
   * at the start of the first night session), removed at sign-out, account switch and opt-out. Its text follows the
   * spoken rules (no baby name unless `sayBabyName`). `localQuiet`.
   */
  nightNotice?: 'localQuiet';
  /**
   * The session's Live Activity (the wake word mode on the iPhone, design 51 section 18.10, T11): the listening state and the
   * last command's short result ("Queued", "Logged", "Not logged" and why; a label such as "Bottle 120 ml") shown on the
   * lock screen and in the Dynamic Island, made and updated on the phone (no push token, no server, no recipient), with no
   * sound, ended when the session stops and at sign-out, account switch and opt-out. Same limits as the night
   * notification (no baby or person name, no free text or heard words, no medicine name, amount, unit or interval). Readable
   * by anyone who sees the phone while it shows. `localQuiet`. Policy wording pending (design 33 section 24.6).
   */
  lockScreenActivity?: 'localQuiet';
  /**
   * Medicines (the wake word mode only, design 51 section 18.7; tap and speak never logs one): `doseAfterYes`: "gave the
   * medicine" logs the dose the app's own button logs (the registered medicine, prescription and dose, copied) only with
   * exactly one active medicine with a fixed dose and only after a spoken "yes", and "is any medicine due" reads the family's
   * own reminders; nothing about a medicine's name, amount, unit or interval is spoken, notified or kept in the iPhone
   * snapshot (which holds the active medicines' internal ids, whether a dose is per kg, and the reminder count and next time).
   */
  medicines?: 'doseAfterYes';
  /**
   * Admin-published voice phrases (docs/design/53-voice-synonym-catalog.md, design 33 section 24.5): `globalListOwnServer`:
   * one list, the same for everyone, downloaded from our own server by the phone apps of a hands-free build (`GET
   * /voice-phrases`, the ordinary signed-in request with an `If-None-Match` tag, nothing about the person, baby or speech),
   * kept in the account's local store until replaced or sign-out, copied into the iPhone snapshot file; shown under Voice
   * commands > Also understood. Never a new command, a medicine, an undo or a delete. Who on the team added or published a
   * phrase is audited on the server (user id only, cleared at account deletion).
   */
  addedPhrases?: 'globalListOwnServer';
  /** Companies that receive something because of it from Lotties (the cry monitor: the encrypted alert to opted-in family members). */
  recipients: readonly ThirdPartyId[];
  /** The platforms that offer it. */
  platforms: readonly ('web' | 'android' | 'ios')[];
}

export const ON_DEVICE_FLOWS: readonly OnDeviceFlow[] = [
  {
    id: 'cryMonitor',
    status: 'active',
    permissions: ['microphone'],
    trigger: 'optIn',
    defaultOn: false,
    consentBy: ['Owner', 'Parent', 'Caregiver'],
    rawSignal: { stored: false, sent: false },
    derivedText: 'none',
    savedEntries: 'cryingSpells',
    dataCategory: 'cryMonitor',
    modelFrom: 'ownServer',
    recipients: ['pushServices'],
    platforms: ['web'],
  },
  {
    // Policy 18: the experimental hands-free voice test of the phone apps (docs/design/49a-voice-lab.md), off by default.
    // Policy 19: it logs the entries it understands, marked handsfree (docs/design/49b-hands-free-logging.md).
    // Policy 20: it also pauses and resumes running timers, someone else's too, changing only their running state.
    id: 'handsFree',
    status: 'experimental',
    permissions: ['microphone', 'speechRecognition'],
    trigger: 'optIn',
    defaultOn: false,
    consentBy: 'self',
    rawSignal: { stored: false, sent: false },
    derivedText: 'memoryUntilExported',
    savedEntries: 'spokenCommands',
    dataCategory: 'handsFree',
    modelFrom: 'phoneSystem',
    voiceCheckResults: 'deviceUntilCleared',
    // Policy 22 as extended before release: the admin-published voice phrases (design 53).
    addedPhrases: 'globalListOwnServer',
    recipients: [],
    platforms: ['android', 'ios'],
  },
  {
    // Policy 21: listening for "lótis" / "Lotties" (docs/design/51-wake-word.md section 7), built behind VITE_WAKE_WORD and
    // the Android flag LOTTIES_WAKE_WORD, in no published app: the policy says it is not available to the public yet.
    // Its guided test and listen-only counters (design 51 section 6, T5) are in the same version: not published either.
    id: 'wakeWord',
    status: 'notPublic',
    permissions: ['microphone', 'notifications'],
    trigger: 'optIn',
    defaultOn: false,
    consentBy: 'self',
    rawSignal: { stored: false, sent: false },
    derivedText: 'memoryUntilExported',
    savedEntries: 'spokenCommands',
    dataCategory: 'handsFree',
    modelFrom: ['ownServer', 'phoneSystem'],
    listening: 'background',
    testCounters: 'deviceNoSpeech',
    voiceCheckResults: 'deviceUntilCleared',
    // Policy 22 as extended before release: the medicine commands (design 51 section 18.7).
    medicines: 'doseAfterYes',
    addedPhrases: 'globalListOwnServer',
    recipients: [],
    platforms: ['android'],
  },
  {
    // Policy 22: listening for "lótis" / "Lotties" on the iPhone (docs/design/51-wake-word.md section 17, T10), built in the
    // wake variant only (VITE_WAKE_WORD and the LottiesWake package, added by prepare_wake_variant.py on CI), internal
    // TestFlight at most: the policy says it is not available to the public yet. Microphone only (iOS shows its indicator),
    // models inside the app, Vosk only; no guided test or listen-only counters on the iPhone (design 51 D10).
    id: 'wakeWordIphone',
    status: 'notPublic',
    permissions: ['microphone', 'notifications'],
    trigger: 'optIn',
    defaultOn: false,
    consentBy: 'self',
    rawSignal: { stored: false, sent: false },
    derivedText: 'memoryOnly',
    savedEntries: 'spokenCommands',
    dataCategory: 'handsFree',
    modelFrom: 'insideApp',
    listening: 'background',
    queuedCommands: 'deviceUntilApplied',
    voiceCheckResults: 'deviceUntilCleared',
    // Policy 22 as extended before release: the night-mode notification (design 51 section 18), local to the iPhone.
    nightNotice: 'localQuiet',
    // The lock-screen Live Activity (design 51 section 18.10), local to the iPhone; policy wording pending (design 33 24.6).
    lockScreenActivity: 'localQuiet',
    medicines: 'doseAfterYes',
    addedPhrases: 'globalListOwnServer',
    recipients: [],
    platforms: ['ios'],
  },
];

/*
 * Data our server derives from a baby's records and keeps (docs/design/33-privacy-audit.md section 20):
 * what the policy must say about each, held by dataFlows.test.ts. A new derived record, or using one for
 * anything else (combining it across families, showing it, exporting it), is a policy change: update it
 * here, in both privacy.<lang>.ts files, the audit and the policy version.
 */
export interface DerivedFlow {
  id: 'predictionAccuracy';
  /** `active`: built and on in production (`PredictionOptions:AccuracyTrackingEnabled`). */
  status: 'active';
  /** Worked out by our server when someone opens the estimates, with no switch of the person's own. */
  trigger: 'automatic';
  /** The row of "What we collect" that describes it. */
  dataCategory: DataCategoryId;
  /** Companies that receive it: none. */
  recipients: readonly ThirdPartyId[];
  /** Combined with other families' records (community statistics): no; `community_prediction_aggregates` is not filled. */
  combinedAcrossFamilies: false;
  /** Shown in the app, in the export file or in the backup file. */
  shownInApp: false;
  inExport: false;
  /**
   * `deletedOnNextRecord`: each time a new accuracy record is saved for a baby, every record of that baby anchored more
   * than `retentionDays` days ago is deleted (`PredictionOptions:OutcomeRetentionDays`, set in
   * deploy/homelab/values/api.yaml). There is no job: a baby with no new record keeps hers until she is erased (account
   * deletion, demo cleanup). Deleting an entry does not delete them.
   */
  retention: 'deletedOnNextRecord';
  retentionDays: 180;
}

export const DERIVED_FLOWS: readonly DerivedFlow[] = [
  {
    id: 'predictionAccuracy',
    status: 'active',
    trigger: 'automatic',
    dataCategory: 'predictionAccuracy',
    recipients: [],
    combinedAcrossFamilies: false,
    shownInApp: false,
    inExport: false,
    retention: 'deletedOnNextRecord',
    retentionDays: 180,
  },
];

/** The rows of the "Companies and services that receive data" table, in order. */
export const THIRD_PARTY_IDS = [
  'cloudflare',
  'pushServices',
  'appPushServices',
  'alexa',
  'addressLookup',
  'userLinks',
  'appStores',
  'github',
] as const;
export type ThirdPartyId = (typeof THIRD_PARTY_IDS)[number];

export interface ThirdParty {
  id: ThirdPartyId;
  /** When data reaches them: a feature the person turns on, a tap of hers, installing a store app, visiting. */
  trigger: 'optIn' | 'userAction' | 'install';
  /** Whether the recipient may process the data outside Brazil (LGPD art. 33: the "transfers" section names it). */
  abroad: boolean;
  /** The curated credits (credits/curated.json) that name this recipient. */
  creditIds: readonly CuratedId[];
}

export const THIRD_PARTIES: readonly ThirdParty[] = [
  // Cloudflare: DNS and reverse proxy for lotties.app and auth.lotties.app; all traffic passes through its network.
  { id: 'cloudflare', trigger: 'userAction', abroad: true, creditIds: ['cloudflare'] },
  // Web Push (built): Google FCM, Mozilla, Apple, Microsoft; the payload is encrypted (RFC 8291).
  { id: 'pushServices', trigger: 'optIn', abroad: true, creditIds: ['webpush'] },
  // Silent pushes for the widgets (docs/design/37b-widget-silent-push.md): Apple APNs for the iOS app (policy 14) and
  // Google FCM for the Android app (policy 13); the app's push token and a message with no content ("sync"), only while
  // a Lotties widget is installed, plus, on Android only, what the Firebase library sends Google to make the token.
  { id: 'appPushServices', trigger: 'userAction', abroad: true, creditIds: [] },
  // The Alexa skill (built, off until the owner enables it): Amazon hears the voice and speaks our answers (no baby name unless the parent turns on sayBabyName, no medicine name unless sayMedicineNames, no data about a doctor but a coded specialty).
  { id: 'alexa', trigger: 'optIn', abroad: true, creditIds: [] },
  // "Find address" in the provider sheet: only the typed CEP or text, sent by our server.
  {
    id: 'addressLookup',
    trigger: 'userAction',
    abroad: true,
    creditIds: ['brasilapi', 'viacep', 'nominatim'],
  },
  // Links the person taps (Open in maps, WhatsApp, tel:, mailto:) and files she shares.
  { id: 'userLinks', trigger: 'userAction', abroad: true, creditIds: [] },
  // Apple App Store and Google Play (when the native apps are published).
  { id: 'appStores', trigger: 'install', abroad: true, creditIds: [] },
  // The source repository and the default contact channel (public issues, private reports). "Report a problem"
  // (landing/outboundLinks.ts) opens the bug form with four technical facts in the address: version, platform,
  // language, route path without ids (policy 11). Nothing is sent by Lotties itself.
  { id: 'github', trigger: 'userAction', abroad: true, creditIds: [] },
];

/*
 * Planned data flows: described in the policy, NOT built (no code collects or uses anything for them).
 * Each has its own policy section that must say it is not active and off by default (dataFlows.test.ts),
 * and a `planned` table listing what it would use; none of it is a row of the "What we collect" table.
 * Activating one is a policy change of its own: build it, then update the section, this entry (status
 * `active`, its data categories and recipients), the audit and the policy version.
 */

/** The rows of the planned table of community insights (docs/design/34-community-insights.md), in order. */
export const COMMUNITY_INSIGHT_IDS = [
  'milk',
  'growth',
  'tummyTime',
  'routine',
  'patterns',
  'crying',
] as const;
export type CommunityInsightId = (typeof COMMUNITY_INSIGHT_IDS)[number];

export interface PlannedFlow {
  id: 'communityInsights';
  /** `planned`: not built, nothing collected; the policy states it in the section title and its first note. */
  status: 'planned';
  /** Only after a separate, specific opt-in (never bundled with sign-up or the policy), off by default. */
  trigger: 'optIn';
  defaultOn: false;
  /** Who may give the consent, per baby (the other roles cannot). */
  consentBy: readonly ('Owner' | 'Parent')[];
  /** The policy section that describes it. */
  sectionId: PolicySectionId;
  /** The rows of its `planned` table. */
  rows: readonly CommunityInsightId[];
  /** Companies that would receive data: none (computed on our own servers). */
  recipients: readonly ThirdPartyId[];
  /** The smallest group of babies (from different families) a published statistic may come from. */
  minGroupSize: number;
}

export const PLANNED_FLOWS: readonly PlannedFlow[] = [
  {
    id: 'communityInsights',
    status: 'planned',
    trigger: 'optIn',
    defaultOn: false,
    consentBy: ['Owner', 'Parent'],
    sectionId: 'community-insights',
    rows: COMMUNITY_INSIGHT_IDS,
    recipients: [],
    minGroupSize: 20,
  },
];

/** How a curated credit relates to personal data. */
export type CreditPrivacy =
  /** Receives data from Lotties: it must be one of THIRD_PARTIES. */
  | { kind: 'recipient'; thirdParty: ThirdPartyId }
  /** Software we run on our own servers: nothing leaves to its authors. */
  | { kind: 'selfHosted' }
  /** A data source, font, icon set, standard, build tool or our own art: nothing about a person goes to it. */
  | { kind: 'noPersonalData' };

/**
 * Every curated credit, classified. A new credit does not compile until it is listed here, so adding a
 * service to the credits forces the question "does it receive personal data?".
 */
export const CURATED_CREDIT_PRIVACY: Readonly<Record<CuratedId, CreditPrivacy>> = {
  cloudflare: { kind: 'recipient', thirdParty: 'cloudflare' },
  anvisa: { kind: 'noPersonalData' },
  pni: { kind: 'noPersonalData' },
  sbp: { kind: 'noPersonalData' },
  sbim: { kind: 'noPersonalData' },
  agenormsSleep: { kind: 'noPersonalData' },
  agenormsFeeding: { kind: 'noPersonalData' },
  agenormsDiapersCrying: { kind: 'noPersonalData' },
  osm: { kind: 'noPersonalData' },
  nominatim: { kind: 'recipient', thirdParty: 'addressLookup' },
  brasilapi: { kind: 'recipient', thirdParty: 'addressLookup' },
  viacep: { kind: 'recipient', thirdParty: 'addressLookup' },
  keycloak: { kind: 'selfHosted' },
  keycloakify: { kind: 'noPersonalData' },
  postgresql: { kind: 'selfHosted' },
  dotnet: { kind: 'selfHosted' },
  buildtools: { kind: 'noPersonalData' },
  webpush: { kind: 'recipient', thirdParty: 'pushServices' },
  // The wake word engine runs inside the Android app (builds with LOTTIES_WAKE_WORD only); nothing goes to its authors.
  voskEngine: { kind: 'noPersonalData' },
  fraunces: { kind: 'noPersonalData' },
  tabler: { kind: 'noPersonalData' },
  // The Cry monitor's model runs on the device, served by our own server: nothing goes to its authors.
  yamnet: { kind: 'noPersonalData' },
  // The wake word models are files our own server hosts; the phone downloads them from us, never from their authors.
  voskModel: { kind: 'noPersonalData' },
  voskModelEn: { kind: 'noPersonalData' },
  audioset: { kind: 'noPersonalData' },
  art: { kind: 'noPersonalData' },
};
