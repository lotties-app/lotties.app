import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE, TUMMY_TIME_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { rememberLastWrite } from './lastWrite';
import { contextFromSlice, planningSliceOf } from './planningSlice';
import { buildWakeSnapshot } from './wakeSnapshot';
import { planOnSlice } from './wakeRules';
import { wakeSnapshotOf } from './wakeQueue';

/*
 * The snapshot file the iOS core plans on (docs/design/51-wake-word.md section 17, D4 and 17.3.4), built from a real
 * local store: the account key (never the database name), the policy, the blocked reasons, nothing but the slice, and
 * the strict readers accept exactly what the builder writes.
 */

const NOW = Date.parse('2026-11-29T03:00:00.000Z');
const KEY = 'a0123456789abcdef0123456789abcdef01234567';
const baby = { id: BABY_ID, role: 'Owner' as const, userId: 'me' };

let db: BabyRoutineDb;

beforeEach(async () => {
  db = testDatabase();
  rememberLastWrite(null);
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE, TUMMY_TIME_TYPE]);
});

afterEach(async () => {
  rememberLastWrite(null);
  await db.delete();
});

const input = (patch: Partial<Parameters<typeof buildWakeSnapshot>[1]> = {}) => ({
  accountKey: KEY,
  baby,
  consentOk: true,
  units: 'metric' as const,
  confirmEveryWrite: true,
  nowMs: NOW,
  timeBottles: false,
  ...patch,
});

async function seed() {
  const at = (minutes: number) => new Date(NOW - minutes * 60_000);
  const nap = await createEvent(
    db,
    {
      babyId: BABY_ID,
      typeId: SLEEP_TYPE.id,
      startedAt: at(40).toISOString(),
      endedAt: null,
      payload: { kind: 'nap', mood: 'family words' },
    },
    { now: () => at(40), newId: () => 'e-nap' },
  );
  await db.events.update(nap.id, { notes: 'a private note' });
  const diaper = await createEvent(
    db,
    {
      babyId: BABY_ID,
      typeId: DIAPER_TYPE.id,
      startedAt: at(5).toISOString(),
      endedAt: at(5).toISOString(),
      payload: { content: 'WET', via: 'handsfree' },
    },
    { now: () => at(5), newId: () => 'e-diaper' },
  );
  rememberLastWrite({
    kind: 'created',
    account: db.name,
    babyId: BABY_ID,
    eventId: diaper.id,
    entry: 'diaper',
    at: diaper.startedAt,
    stamp: diaper.clientUpdatedAt ?? diaper.updatedAt,
  });
}

describe('buildWakeSnapshot', () => {
  it('writes the envelope with the account key everywhere, the policy, and the slice only', async () => {
    await seed();
    const file = await buildWakeSnapshot(db, input());
    expect(file).toMatchObject({
      format: 'lotties-wake-snapshot',
      version: 1,
      accountKey: KEY,
      writtenAt: NOW,
      confirmEveryWrite: true,
      blocked: null,
    });
    expect(file.slice?.account).toBe(KEY);
    expect(file.slice?.last).toMatchObject({ account: KEY, eventId: 'e-diaper' });
    const text = JSON.stringify(file);
    expect(text).not.toContain(db.name);
    expect(text).not.toContain('family words');
    expect(text).not.toContain('a private note');
    // The strict readers take back exactly what was written.
    const revived = JSON.parse(text) as unknown;
    expect(wakeSnapshotOf(revived)).toEqual(file);
    expect(planningSliceOf((revived as { slice: unknown }).slice)).toEqual(file.slice);
  });

  it('plans on the file as on the store: "acordou" stops the running nap, "desfazer" removes the diaper', async () => {
    await seed();
    const file = wakeSnapshotOf(JSON.parse(JSON.stringify(await buildWakeSnapshot(db, input()))));
    const slice = file?.slice;
    expect(slice).toBeTruthy();
    if (!slice) return;
    const moment = new Date(NOW + 60_000);
    expect(planOnSlice({ kind: 'sleep_end' }, slice, moment).writes[0]).toMatchObject({
      op: 'stop',
      id: 'e-nap',
    });
    expect(planOnSlice({ kind: 'undo' }, slice, moment).writes).toEqual([
      { op: 'delete', id: 'e-diaper' },
    ]);
    expect(contextFromSlice(slice, moment).account).toBe(KEY);
  });

  it("drops another account's undo slot", async () => {
    await seed();
    rememberLastWrite({
      kind: 'stopped',
      account: 'another-database',
      babyId: BABY_ID,
      at: new Date(NOW).toISOString(),
    });
    expect((await buildWakeSnapshot(db, input())).slice?.last).toBeNull();
  });

  it.each([
    ['consent_required', { consentOk: false }],
    ['no_baby', { baby: null }],
    ['role_cannot_log', { baby: { ...baby, role: 'Viewer' as const } }],
    ['role_cannot_log', { baby: { ...baby, role: 'Doctor' as const } }],
  ] as const)('is blocked (%s) with no slice at all', async (blocked, patch) => {
    await seed();
    const file = await buildWakeSnapshot(db, input(patch));
    expect(file).toMatchObject({ blocked, slice: null });
    expect(wakeSnapshotOf(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it('carries the policy as the person set it', async () => {
    expect(
      (await buildWakeSnapshot(db, input({ confirmEveryWrite: false }))).confirmEveryWrite,
    ).toBe(false);
  });
});

describe('the strict readers refuse anything else', () => {
  it.each([
    ['another format', (f: Record<string, unknown>) => ({ ...f, format: 'x' })],
    ['another version', (f: Record<string, unknown>) => ({ ...f, version: 2 })],
    ['an extra member', (f: Record<string, unknown>) => ({ ...f, text: 'ela dormiu' })],
    ['a bad account key', (f: Record<string, unknown>) => ({ ...f, accountKey: 'me@x.com' })],
    [
      'a slice of another account',
      (f: Record<string, unknown>) => ({ ...f, accountKey: 'a' + 'b'.repeat(40) }),
    ],
    [
      'a policy that is not a boolean',
      (f: Record<string, unknown>) => ({ ...f, confirmEveryWrite: 'yes' }),
    ],
    ['blocked with a slice', (f: Record<string, unknown>) => ({ ...f, blocked: 'no_baby' })],
    ['an unknown block', (f: Record<string, unknown>) => ({ ...f, blocked: 'tired', slice: null })],
    ['no slice and no block', (f: Record<string, unknown>) => ({ ...f, slice: null })],
    [
      'an entry with a note',
      (f: Record<string, unknown>) => {
        const slice = f.slice as { events: Record<string, unknown>[] };
        return { ...f, slice: { ...slice, events: [{ ...slice.events[0], notes: 'x' }] } };
      },
    ],
    [
      'an entry with an extra member',
      (f: Record<string, unknown>) => {
        const slice = f.slice as { events: Record<string, unknown>[] };
        return { ...f, slice: { ...slice, events: [{ ...slice.events[0], said: 'x' }] } };
      },
    ],
    [
      'a type the rules do not plan on',
      (f: Record<string, unknown>) => {
        const slice = f.slice as { types: Record<string, unknown>[] };
        return { ...f, slice: { ...slice, types: [{ ...slice.types[0], key: 'tummy_time' }] } };
      },
    ],
    [
      'units that do not exist',
      (f: Record<string, unknown>) => ({
        ...f,
        slice: { ...(f.slice as object), units: 'imperial' },
      }),
    ],
  ])('refuses %s', async (_, change) => {
    await seed();
    const file = JSON.parse(JSON.stringify(await buildWakeSnapshot(db, input()))) as Record<
      string,
      unknown
    >;
    expect(wakeSnapshotOf(file)).not.toBeNull();
    expect(wakeSnapshotOf(change(file))).toBeNull();
  });
});
