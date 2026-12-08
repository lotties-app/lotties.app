import {
  canDecideProposals,
  canLog,
  canPropose,
  canSeeAppointments,
  canSeeFamilyRecords,
  canWrite,
  isOwner,
} from '../baby/permissions';
import { cryMonitorEnabled } from '../cryMonitor/featureFlag';
import type { Baby } from '../db/models';
import type { IconName } from '../ui/icons';

/*
 * The Hub's catalogue: every place the Hub can open, in which section it sits and who sees it.
 * Pure data and rules; the page adds the live parts (badges, search, shortcuts). Titles and hints
 * live in the catalog under `hub.entries.<id>`.
 */

export const HUB_SECTIONS = ['care', 'family', 'app'] as const;
export type HubSectionId = (typeof HUB_SECTIONS)[number];

export const HUB_ENTRY_IDS = [
  'appointments',
  'providers',
  'vaccines',
  'growth',
  'medicines',
  'formulas',
  'notes',
  'fromDoctor',
  'myProposals',
  'patients',
  'members',
  'invite',
  'doctorAccess',
  'settings',
  'board',
  'voicePhrases',
  'import',
  'export',
  'backupImport',
  'cryMonitor',
  'install',
  'updates',
  'logs',
  'welcome',
  'about',
  'credits',
  'privacy',
] as const;
export type HubEntryId = (typeof HUB_ENTRY_IDS)[number];

export interface HubEntry {
  id: HubEntryId;
  section: HubSectionId;
  icon: IconName;
  to: string;
}

/** In the order the sections list them. */
export const HUB_ENTRIES: readonly HubEntry[] = [
  { id: 'appointments', section: 'care', icon: 'event', to: '/appointments' },
  { id: 'providers', section: 'care', icon: 'stethoscope', to: '/hub/providers' },
  { id: 'vaccines', section: 'care', icon: 'vaccine', to: '/vaccines' },
  { id: 'growth', section: 'care', icon: 'ruler', to: '/insights#growth' },
  { id: 'medicines', section: 'care', icon: 'pill', to: '/hub/medicines' },
  { id: 'formulas', section: 'care', icon: 'flask', to: '/hub/formulas' },
  { id: 'notes', section: 'care', icon: 'note', to: '/notes' },
  { id: 'fromDoctor', section: 'care', icon: 'stethoscope', to: '/from-doctor' },
  { id: 'myProposals', section: 'care', icon: 'stethoscope', to: '/proposals' },
  { id: 'patients', section: 'care', icon: 'users', to: '/doctor' },
  { id: 'members', section: 'family', icon: 'users', to: '/hub/family' },
  { id: 'invite', section: 'family', icon: 'user-plus', to: '/hub/family#invite' },
  { id: 'doctorAccess', section: 'family', icon: 'stethoscope', to: '/hub/family#doctor-access' },
  { id: 'settings', section: 'app', icon: 'settings', to: '/settings' },
  // The project board (docs/design/36-project-board.md): internal, no baby data, board roles only.
  { id: 'board', section: 'app', icon: 'board', to: '/hub/board' },
  // Admin-editable voice phrases (docs/design/53-voice-synonym-catalog.md section 6): global, no baby data, voice admins only.
  { id: 'voicePhrases', section: 'app', icon: 'microphone', to: '/admin/voice-phrases' },
  { id: 'import', section: 'app', icon: 'upload-file', to: '/hub/import' },
  { id: 'export', section: 'app', icon: 'archive', to: '/hub/export' },
  { id: 'backupImport', section: 'app', icon: 'cloud-upload', to: '/hub/backup' },
  { id: 'cryMonitor', section: 'app', icon: 'microphone', to: '/hub/cry-monitor' },
  { id: 'install', section: 'app', icon: 'download', to: '/hub/install' },
  { id: 'updates', section: 'app', icon: 'refresh', to: '/hub/updates' },
  { id: 'logs', section: 'app', icon: 'info', to: '/hub/logs' },
  { id: 'welcome', section: 'app', icon: 'home', to: '/welcome' },
  { id: 'about', section: 'app', icon: 'info', to: '/hub/about' },
  { id: 'credits', section: 'app', icon: 'heart', to: '/hub/credits' },
  { id: 'privacy', section: 'app', icon: 'lock', to: '/hub/privacy' },
];

export interface HubContext {
  /** The selected baby; `undefined` for a doctor with no baby of her own, or before one exists. */
  baby: Baby | undefined;
  /** Whether the user has patients (babies shared with her as a Doctor). */
  hasPatients: boolean;
  /** Whether the baby has a doctor, or something from one (the "From your doctor" inbox). */
  hasDoctorContent: boolean;
  /** The iOS/Android app: store releases update it, so there is no update check. */
  native: boolean;
  /** Running as the installed web app (standalone): nothing left to install. */
  installed: boolean;
  /** This browser has what the cry monitor needs (microphone, AudioWorklet, WebAssembly, workers). */
  cryMonitorSupported: boolean;
  /** `GET /board/me` granted read access to the project board (unknown or none: false). */
  board?: boolean;
  /** `GET /voice-phrases/admin/me` answered 200 (the feature on and the voice admin role; unknown or none: false). */
  voicePhrases?: boolean;
  /** A demo account (docs/design/45-try-it-demo.md): no invites, doctor access, import, export or backup restore. */
  demo?: boolean;
}

/** Whether the person sees the entry (role-aware: the server enforces the same rules). */
export function isEntryVisible(id: HubEntryId, ctx: HubContext): boolean {
  const { baby } = ctx;
  switch (id) {
    case 'settings':
    case 'logs':
    case 'about':
    case 'credits':
    case 'privacy':
    case 'welcome':
      return true;
    case 'install':
      return !ctx.native && !ctx.installed;
    case 'updates':
      return !ctx.native;
    case 'board':
      // Online only, never in the native app nor for a Doctor with no family of her own.
      return !!ctx.board && !ctx.native && !(ctx.hasPatients && !baby);
    case 'voicePhrases':
      // As the board: online only, never in the native app nor for a Doctor with no family of her own.
      return !!ctx.voicePhrases && !ctx.native && !(ctx.hasPatients && !baby);
    case 'patients':
      return ctx.hasPatients;
    case 'appointments':
      return !!baby && canSeeAppointments(baby);
    case 'providers':
      // The directory names the family's own doctors and clinics: never shown to the Doctor.
      return !!baby && canSeeFamilyRecords(baby);
    case 'fromDoctor':
      return !!baby && canDecideProposals(baby) && ctx.hasDoctorContent;
    case 'myProposals':
      return !!baby && canPropose(baby);
    case 'invite':
    case 'doctorAccess':
      return !ctx.demo && !!baby && isOwner(baby);
    case 'import':
    case 'export':
      return !ctx.demo && !!baby && canWrite(baby);
    case 'backupImport':
      if (ctx.demo) return false;
      // A backup restores into a new baby of anyone's; into the selected one only for who may write to it.
      return baby ? canWrite(baby) : !ctx.hasPatients;
    case 'cryMonitor':
      // Switched off unless the build turns it on (cryMonitor/featureFlag.ts). It logs fussy spells:
      // the roles that log. Web only for now (docs/design/35 section 8).
      if (!cryMonitorEnabled()) return false;
      return !!baby && canLog(baby) && !ctx.native && ctx.cryMonitorSupported;
    case 'vaccines':
    case 'growth':
    case 'medicines':
    case 'formulas':
    case 'notes':
    case 'members':
      return !!baby;
  }
}

export function visibleEntries(ctx: HubContext): HubEntry[] {
  return HUB_ENTRIES.filter((entry) => isEntryVisible(entry.id, ctx));
}

/** Entries that can be a shortcut: the baby's care and family places, not the app's own pages. */
export function canBeShortcut(entry: HubEntry): boolean {
  return entry.section !== 'app';
}

/**
 * Where shortcuts start before the person has used anything (a new account): the things parents
 * open most, in this order.
 */
export const DEFAULT_SHORTCUT_ORDER: readonly HubEntryId[] = [
  'vaccines',
  'appointments',
  'growth',
  'medicines',
  'notes',
  'fromDoctor',
  'patients',
  'myProposals',
  'formulas',
  'members',
  'providers',
];

export const SHORTCUT_COUNT = 4;
