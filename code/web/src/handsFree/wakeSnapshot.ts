import { canLog } from '../baby/permissions';
import type { BabyRoutineDb } from '../db/database';
import type { Baby, BabyEvent } from '../db/models';
import { eventsStartedSince, eventTypesFor, formulasFor, runningEvents } from '../db/queries';
import { DAY_MS } from '../now/eventFacts';
import { loadTimeBottles } from '../presets/timeBottlesStorage';
import type { UnitSystem } from '../units/system';
import { LOOKBACK_DAYS, type HandsFreeContext } from './handsFreeRules';
import { readLastWrite } from './lastWrite';
import { loadMedicationFacts } from './medicationRead';
import { SNAPSHOT_REMINDER_HORIZON_MS } from './medicationFacts';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import { planningSlice } from './planningSlice';
import {
  WAKE_FILE_VERSION,
  WAKE_SNAPSHOT_FORMAT,
  type WakeBlocked,
  type WakeSnapshotFile,
  type WakeSnapshotPhrases,
} from './wakeQueue';

/*
 * The snapshot file the iOS core plans on (docs/design/51-wake-word.md section 17, D4 and 17.3.4), built by the page
 * from the local store. Read-only: it reads what the runner reads (the selected baby's last 30 days and running
 * entries, its event types and formulas, "Time bottle feedings", the undo slot) and keeps only the slice the rules
 * need (planningSlice.ts), with the account written as the opaque account key, never the device database name. Blocked
 * (no current core consent, no baby, a role that cannot log): no slice at all. It also carries the voice phrases the
 * page kept (design 53 section 5.3, `snapshotPhrasesFrom`; never with a blocked one). The page writes it (wakeWord/, P3);
 * nothing here writes.
 */

export type { WakeBlocked, WakeSnapshotFile, WakeSnapshotPhrases } from './wakeQueue';

export interface WakeSnapshotInput {
  /** The opaque account key (wakeWord/wakeHost.ts `wakeAccountKey(db.name)`). */
  accountKey: string;
  /** The selected baby, null when none. */
  baby: Pick<Baby, 'id' | 'role' | 'userId'> | null;
  /** A current core consent (design 38). */
  consentOk: boolean;
  units: UnitSystem;
  /** The person's policy "ask before every write" (wakeWord/wakeSettings.ts, design 51 D6). */
  confirmEveryWrite: boolean;
  /** The page's clock (epoch ms): the slice's "now" and `writtenAt`. */
  nowMs: number;
  /** Tests: "Time bottle feedings" (default: this device's setting). */
  timeBottles?: boolean;
  /** The voice phrases this page kept (`snapshotPhrasesFrom`, design 53 section 5.3); none: the member is absent. */
  phrases?: WakeSnapshotPhrases | null;
}

/**
 * The snapshot's `phrases` member (docs/design/53-voice-synonym-catalog.md section 5.3) from the lists the page applied
 * per language with its full check (voice/phrases/phraseGate.ts `applyPhrases`): the kept entries only, as the document
 * holds them, of the newest version among the lists (a list of an older version, read while the copy changed, is left
 * out), with the page's core bundle id. Null when no entry was kept, so the snapshot is then the one without the feature.
 */
export function snapshotPhrasesFrom(
  lists: readonly (AppliedPhrases | null)[],
  bundle: string,
): WakeSnapshotPhrases | null {
  const kept = lists.filter(
    (list): list is AppliedPhrases => list !== null && list.version > 0 && list.entries.length > 0,
  );
  if (kept.length === 0) return null;
  const version = Math.max(...kept.map((list) => list.version));
  const entries: WakeSnapshotPhrases['entries'] = {};
  for (const list of kept) {
    if (list.version !== version || (list.locale !== 'pt-BR' && list.locale !== 'en')) continue;
    entries[list.locale] = list.entries.map(({ id, phrase, intent, slots, trusted }) => ({
      id,
      phrase,
      intent,
      slots: { ...slots },
      trusted,
    }));
  }
  return { version, bundle, entries };
}

/** Why the core may not write now, in the order the Android host checks it (wakeHost.ts `notReady`). */
function blockedOf(input: WakeSnapshotInput): WakeBlocked | null {
  if (!input.consentOk) return 'consent_required';
  if (!input.baby) return 'no_baby';
  if (!canLog(input.baby)) return 'role_cannot_log';
  return null;
}

async function readEvents(db: BabyRoutineDb, babyId: string, now: Date): Promise<BabyEvent[]> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS).toISOString();
  const byId = new Map<string, BabyEvent>();
  for (const event of [
    ...(await eventsStartedSince(db, babyId, since)),
    ...(await runningEvents(db, babyId)),
  ]) {
    byId.set(event.id, event);
  }
  return [...byId.values()];
}

/** The hands-free context of the selected baby, read as the runner reads it, with the account key as the account. */
async function readContext(
  db: BabyRoutineDb,
  baby: Pick<Baby, 'id' | 'role' | 'userId'>,
  input: WakeSnapshotInput,
): Promise<HandsFreeContext> {
  const now = new Date(input.nowMs);
  return db.transaction(
    'r',
    [db.events, db.eventTypes, db.formulas, db.medications, db.prescriptions],
    async () => {
      const stored = readLastWrite();
      // Only this account's slot for this baby, rewritten to the account key; another one is no slot here.
      const last =
        stored && stored.account === db.name && stored.babyId === baby.id
          ? { ...stored, account: input.accountKey }
          : null;
      const lastStored =
        last?.kind === 'created' ? ((await db.events.get(last.eventId)) ?? null) : null;
      const types = await eventTypesFor(db, baby.id);
      const events = await readEvents(db, baby.id, now);
      return {
        baby,
        types,
        events,
        formulas: await formulasFor(db, baby.id),
        timeBottles: input.timeBottles ?? loadTimeBottles(),
        now,
        account: input.accountKey,
        last,
        lastStored,
        // The reminder answer is checked minute by minute for the next hours: the locked phone answers from it.
        medication: await loadMedicationFacts(
          db,
          baby.id,
          types,
          events,
          now,
          SNAPSHOT_REMINDER_HORIZON_MS,
        ),
      };
    },
  );
}

/** The snapshot file of this account now (design 51 section 17.3.4). */
export async function buildWakeSnapshot(
  db: BabyRoutineDb,
  input: WakeSnapshotInput,
): Promise<WakeSnapshotFile> {
  const base = {
    format: WAKE_SNAPSHOT_FORMAT,
    version: WAKE_FILE_VERSION,
    accountKey: input.accountKey,
    writtenAt: input.nowMs,
    confirmEveryWrite: input.confirmEveryWrite,
  } as const;
  const blocked = blockedOf(input);
  if (blocked !== null || !input.baby) {
    return { ...base, blocked: blocked ?? 'no_baby', slice: null };
  }
  const context = await readContext(db, input.baby, input);
  return {
    ...base,
    blocked: null,
    slice: planningSlice(context, { units: input.units, consentOk: true }),
    ...(input.phrases ? { phrases: input.phrases } : {}),
  };
}
