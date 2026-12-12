import { describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { hasPendingInvite, stashPendingInvite } from '../invite/inviteToken';
import { readStoredVoiceCheck, writeStoredVoiceCheck } from '../settings/voiceCheckStorage';
import { endAccountSession } from './endSession';

function fakeDb(order: string[]): BabyRoutineDb {
  return {
    delete: async () => {
      order.push('db');
    },
  } as unknown as BabyRoutineDb;
}

describe('endAccountSession', () => {
  it('releases the push device first, while the access token still works', async () => {
    const order: string[] = [];
    await endAccountSession(
      fakeDb(order),
      async () => {
        order.push('logout');
      },
      async () => {
        order.push('push');
      },
    );
    expect(order).toEqual(['push', 'db', 'logout']);
  });

  it('signs out even when releasing the device fails', async () => {
    const order: string[] = [];
    await endAccountSession(
      fakeDb(order),
      async () => {
        order.push('logout');
      },
      async () => {
        throw new Error('push failed');
      },
    );
    expect(order).toEqual(['db', 'logout']);
  });

  it('clears the voice check results with the account (sign-out and account deletion both end here)', async () => {
    writeStoredVoiceCheck('{"rows":[],"missed":[]}');
    await endAccountSession(fakeDb([]), async () => undefined);
    expect(readStoredVoiceCheck()).toBeNull();
  });

  it('drops an invite token still waiting on the device', async () => {
    stashPendingInvite('tok-123');
    await endAccountSession(fakeDb([]), async () => undefined);
    expect(hasPendingInvite()).toBe(false);
  });
});
