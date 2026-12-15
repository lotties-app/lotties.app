import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { testDatabase } from '../test/fakeApi';
import { FakeWakePlatform } from './fakeWakePlatform';
import { registerWakeController, WakeController } from './wakeController';
import { borrowWakeMicrophone, lendMicrophone, type WakeLoan } from './wakeLoan';

/*
 * The microphone lent by a wake session for the lock screen widget's one command (docs/design/51-wake-word.md section
 * 18.11, T13): paused before the listen, listening again after it, never left in the person's 30-minute pause; a
 * session the person paused stays paused; one that cannot be paused keeps the microphone.
 */

let db: BabyRoutineDb;
let fake: FakeWakePlatform;
let controller: WakeController;

function make(): WakeController {
  return new WakeController({
    platform: fake,
    db,
    app: () => ({ baby: null, consentOk: true, units: 'metric' }),
    modelOrigin: 'https://lotties.test',
    appLanguage: () => 'pt-BR',
    recordConsent: () => undefined,
  });
}

beforeEach(() => {
  db = testDatabase();
  fake = new FakeWakePlatform();
  controller = make();
});

afterEach(async () => {
  registerWakeController(null);
  await controller.dispose();
  await db.delete();
});

const lent = (loan: WakeLoan) => {
  if (loan.kind !== 'lent') throw new Error(`expected a loan, got ${loan.kind}`);
  return loan;
};
const pausesAndResumes = () => fake.calls.filter((call) => call === 'pause' || call === 'resume');

describe("lending the wake session's microphone", () => {
  it('is free when no session runs, and pauses nothing', async () => {
    expect(await lendMicrophone(controller)).toEqual({ kind: 'free' });
    fake.running(controller.accountKey, 'pt-BR');
    fake.emitState({ phase: 'stopped', reason: 'user' });
    expect(await lendMicrophone(controller)).toEqual({ kind: 'free' });
    expect(pausesAndResumes()).toEqual([]);
  });

  it('pauses a listening session for the command and gives it back once', async () => {
    const sessionId = fake.running(controller.accountKey, 'pt-BR');
    const loan = lent(await lendMicrophone(controller));
    expect(fake.state).toMatchObject({ sessionId, phase: 'paused', reason: 'user' });
    await loan.giveBack();
    expect(fake.state).toMatchObject({ sessionId, phase: 'listening', pausedUntil: null });
    await loan.giveBack();
    expect(pausesAndResumes()).toEqual(['pause', 'resume']);
  });

  it.each(['starting', 'wake_heard', 'command'] as const)(
    "pauses it in phase %s too (the microphone is the session's)",
    async (phase) => {
      fake.running(controller.accountKey, 'pt-BR', { phase });
      const loan = lent(await lendMicrophone(controller));
      expect(fake.state.phase).toBe('paused');
      await loan.giveBack();
      expect(fake.state.phase).toBe('listening');
    },
  );

  it('turns an interruption pause into a pause for the command, then listening', async () => {
    fake.running(controller.accountKey, 'pt-BR', { phase: 'paused', reason: 'interrupted' });
    const loan = lent(await lendMicrophone(controller));
    expect(fake.state.reason).toBe('user');
    await loan.giveBack();
    expect(fake.state.phase).toBe('listening');
  });

  it("leaves the person's own pause as it is", async () => {
    fake.running(controller.accountKey, 'pt-BR');
    await fake.pause();
    const until = fake.state.pausedUntil;
    fake.calls.length = 0;
    expect(await lendMicrophone(controller)).toEqual({ kind: 'free' });
    expect(fake.state).toMatchObject({ phase: 'paused', reason: 'user', pausedUntil: until });
    expect(pausesAndResumes()).toEqual([]);
  });

  it("does not take another account's session", async () => {
    fake.running('another-account', 'pt-BR');
    expect(await lendMicrophone(controller)).toEqual({ kind: 'busy' });
    expect(fake.state.phase).toBe('listening');
    expect(pausesAndResumes()).toEqual([]);
  });

  it('is busy when the session did not pause, or native did not answer', async () => {
    fake.running(controller.accountKey, 'pt-BR');
    fake.pause = async () => {
      fake.calls.push('pause');
      return fake.state;
    };
    expect(await lendMicrophone(controller)).toEqual({ kind: 'busy' });
    fake.pause = async () => {
      throw new Error('plugin gone');
    };
    expect(await lendMicrophone(controller)).toEqual({ kind: 'busy' });
    fake.status = async () => {
      throw new Error('plugin gone');
    };
    expect(await lendMicrophone(controller)).toEqual({ kind: 'busy' });
    expect(fake.state.phase).toBe('listening');
  });

  it('gives nothing back when the person stopped or resumed meanwhile', async () => {
    fake.running(controller.accountKey, 'pt-BR');
    const stopped = lent(await lendMicrophone(controller));
    await fake.stop('user');
    await stopped.giveBack();
    expect(fake.state.phase).toBe('stopped');

    fake.running(controller.accountKey, 'pt-BR');
    const resumed = lent(await lendMicrophone(controller));
    await fake.resume();
    fake.calls.length = 0;
    await resumed.giveBack();
    expect(pausesAndResumes()).toEqual([]);
  });

  it('asks once more when native ignored the first resume, and never more than twice', async () => {
    fake.running(controller.accountKey, 'pt-BR');
    const loan = lent(await lendMicrophone(controller));
    const real = fake.resume.bind(fake);
    let ignored = 0;
    fake.resume = async () => {
      if (ignored < 1) {
        ignored += 1;
        fake.calls.push('resume');
        return fake.state;
      }
      return real();
    };
    await loan.giveBack();
    expect(fake.state.phase).toBe('listening');
    expect(pausesAndResumes()).toEqual(['pause', 'resume', 'resume']);

    const stuck = lent(await lendMicrophone(controller));
    fake.resume = async () => {
      fake.calls.push('resume');
      return fake.state;
    };
    fake.calls.length = 0;
    await stuck.giveBack();
    expect(pausesAndResumes()).toEqual(['resume', 'resume']);
  });

  it("a failed resume is native's interruption pause, which native tries again: not asked again here", async () => {
    fake.running(controller.accountKey, 'pt-BR');
    const loan = lent(await lendMicrophone(controller));
    fake.resume = async () => {
      fake.calls.push('resume');
      fake.emitState({ phase: 'paused', reason: 'interrupted', pausedUntil: null });
      return fake.state;
    };
    fake.calls.length = 0;
    await loan.giveBack();
    expect(pausesAndResumes()).toEqual(['resume']);
    expect(fake.state.reason).toBe('interrupted');
  });
});

describe('borrowing it from the hands-free page', () => {
  it('goes through the registered controller', async () => {
    registerWakeController(controller);
    fake.running(controller.accountKey, 'pt-BR');
    const loan = lent(await borrowWakeMicrophone({ platform: () => fake }));
    expect(fake.state.phase).toBe('paused');
    await loan.giveBack();
    expect(fake.state.phase).toBe('listening');
  });

  it('does not wait for the controller when no session holds the microphone (a cold start)', async () => {
    const started = Date.now();
    expect(await borrowWakeMicrophone({ platform: () => fake, waitMs: 60_000 })).toEqual({
      kind: 'free',
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await borrowWakeMicrophone({ platform: () => null })).toEqual({ kind: 'free' });
  });

  it('waits for the controller when a session holds the microphone, else does not listen', async () => {
    fake.running(controller.accountKey, 'pt-BR');
    const waiting = borrowWakeMicrophone({ platform: () => fake, waitMs: 1_000 });
    setTimeout(() => registerWakeController(controller), 10);
    const loan = lent(await waiting);
    await loan.giveBack();
    registerWakeController(null);
    expect(await borrowWakeMicrophone({ platform: () => fake, waitMs: 20 })).toEqual({
      kind: 'busy',
    });
  });
});
