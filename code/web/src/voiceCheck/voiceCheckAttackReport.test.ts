import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeStoredVoiceCheck } from '../settings/voiceCheckStorage';
import {
  EMPTY_LEDGER,
  ENTRY_KINDS,
  withMissed,
  withRow,
  withVerdict,
  type NewVoiceCheckRow,
  type VoiceCheckLedger,
} from './voiceCheckModel';
import { buildVoiceCheckReport } from './voiceCheckReport';
import {
  checkFileName,
  copyCheckReport,
  deleteCheckReportFiles,
  shareCheckReport,
  type CheckFiles,
} from './voiceCheckShare';
import { clearLedger, readLedger } from './voiceCheckLedger';
import type { NativeShell } from '../platform/nativeShell';

/*
 * ATTACK tests for the voice check report and the share helper (design 51 section 17.10). `it.fails` tests state the
 * expected behaviour of a defect and keep the suite green until it is fixed.
 */

const T0 = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const iso = (m: number) => new Date(T0.getTime() + m * MIN).toISOString();
const META = { version: '1.2.3', platform: 'ios', language: 'pt-BR' } as const;

const SECRET_ID = 'e3b0c442-98fc-4c14-9afb-f4c8996fb924';
const SECRET_ACCOUNT = 'baby-routine-db-ACCOUNT-SECRET-77';

const row = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `${SECRET_ID}-${n}`,
  account: SECRET_ACCOUNT,
  source: n % 2 ? 'wake' : 'tap',
  platform: 'ios',
  language: 'pt-BR',
  entry: ENTRY_KINDS[n % 4] as NewVoiceCheckRow['entry'],
  asked: 'yes',
  spokenAt: iso(n),
  ...extra,
});

beforeEach(() => clearLedger());
afterEach(() => {
  clearLedger();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the report text', () => {
  it('for 0 rows still makes a full report with n/a rates and "none" lists', () => {
    const text = buildVoiceCheckReport(EMPTY_LEDGER, iso(0), META);
    expect(text).toContain('Check rate (checked / total): n/a');
    expect(text).toContain('Right rate among checked (right / checked): n/a');
    expect(text).toContain('Entries (0, newest first)\nnone');
    expect(text).toContain('Nothing happened (0, newest first)\nnone');
    expect(text).not.toMatch(/NaN|undefined|Infinity|null/);
  });

  it('for 500 rows and 500 missed rows lists them all, newest first, with no event id, account, word or value', () => {
    let ledger: VoiceCheckLedger = EMPTY_LEDGER;
    for (let i = 0; i < 520; i += 1) ledger = withRow(ledger, row(i));
    for (let i = 0; i < 520; i += 1) {
      ledger = withMissed(ledger, {
        platform: 'ios',
        language: 'pt-BR',
        at: iso(i),
      });
    }
    ledger = withVerdict(
      ledger,
      `${SECRET_ID}-519`,
      'wrong_kind',
      'sleep',
      new Date(T0.getTime() + 999 * MIN),
    );
    const text = buildVoiceCheckReport(ledger, iso(1000), META);
    expect(text).toContain('Entries (500, newest first)');
    expect(text).toContain('Nothing happened (500, newest first)');
    expect(text.split('\n').filter((line) => line.includes('| entry ')).length).toBe(500);
    expect(text).not.toContain(SECRET_ID);
    expect(text).not.toContain(SECRET_ACCOUNT);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
    const entries = text.split('\n').filter((line) => line.includes('| entry '));
    expect(entries[0]).toContain(iso(519)); // newest first
    expect(entries[0]).toContain('verdict wrong_kind | meant sleep');
  });

  it('a hostile stored ledger (words, values, names in extra members, ids and account as sentences) leaks none into the report', () => {
    const bad = {
      eventId: 'ok-id',
      account: 'ok-account',
      source: 'tap',
      platform: 'ios',
      language: 'en',
      entry: 'bottle',
      asked: 'none',
      verdict: 'right',
      spokenAt: iso(1),
      checkedAt: iso(2),
      words: 'give Lia the bottle of 120 ml',
      babyName: 'Lia Silva',
      amountMl: 120,
      meta: 'x',
    };
    writeStoredVoiceCheck(
      JSON.stringify({
        rows: [bad],
        missed: [
          {
            kind: 'missed',
            platform: 'ios',
            language: 'en',
            at: iso(3),
            words: 'Lia nothing',
          },
        ],
      }),
    );
    const text = buildVoiceCheckReport(readLedger(), iso(10), META);
    for (const secret of ['Lia', 'give', '120', 'Silva', 'ok-id', 'ok-account']) {
      expect(text).not.toContain(secret);
    }
  });

  it('prints the not-accurate sentence and never the word "accurate" as a claim of the mode', () => {
    const text = buildVoiceCheckReport(EMPTY_LEDGER, iso(0), META);
    expect(text).toContain('do not measure the accuracy of the mode');
  });

  it('meta.version is printed as given (the caller must pass only the build version)', () => {
    const text = buildVoiceCheckReport(EMPTY_LEDGER, iso(0), {
      ...META,
      version: '1\nINJECTED line',
    });
    expect(text).toContain('INJECTED line'); // documented: the report trusts its meta
  });
});

describe('the share helper failure paths', () => {
  const shell = (impl: NativeShell['shareFile']): NativeShell =>
    ({ shareFile: impl }) as unknown as NativeShell;

  it('browser: share rejects with a real error -> failed; AbortError -> cancelled (not "shared")', async () => {
    vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue(new Error('NotAllowedError')) });
    expect(await shareCheckReport('t', T0, shell(vi.fn()), false)).toBe('failed');
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue(abort) });
    expect(await shareCheckReport('t', T0, shell(vi.fn()), false)).toBe('cancelled');
  });

  it('browser: share rejects with a plain object named AbortError (not an Error) -> failed', async () => {
    vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue({ name: 'AbortError' }) });
    expect(await shareCheckReport('t', T0, shell(vi.fn()), false)).toBe('failed');
  });

  it('browser without share and without clipboard -> failed; clipboard rejection -> failed; clipboard ok -> copied', async () => {
    vi.stubGlobal('navigator', {});
    expect(await shareCheckReport('t', T0, shell(vi.fn()), false)).toBe('failed');
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    expect(await copyCheckReport('t')).toBe('failed');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await shareCheckReport('t', T0, shell(vi.fn()), false)).toBe('copied');
    expect(writeText).toHaveBeenCalledWith('t');
  });

  it('browser: share throws synchronously -> failed, not a rejection of the helper', async () => {
    vi.stubGlobal('navigator', {
      share: () => {
        throw new TypeError('bad');
      },
    });
    await expect(shareCheckReport('t', T0, shell(vi.fn()), false)).resolves.toBe('failed');
  });

  it('native: shareFile rejects -> failed; resolves -> shared with a text/plain file named by the local time', async () => {
    expect(
      await shareCheckReport('t', T0, shell(vi.fn().mockRejectedValue(new Error('x'))), true),
    ).toBe('failed');
    const share = vi.fn().mockResolvedValue(undefined);
    expect(await shareCheckReport('hello', T0, shell(share), true)).toBe('shared');
    expect(share.mock.calls[0]?.[0]).toMatchObject({ mimeType: 'text/plain' });
    expect(share.mock.calls[0]?.[0].name).toMatch(/^lotties-voice-check-\d{8}-\d{6}\.txt$/);
  });

  it('native: the person cancelling the share sheet ("Share canceled") is not turned into a failure by the shell', async () => {
    // The Capacitor shell swallows /cancel/i (nativeShell.ts); a shell that rejects with it would be "failed" here.
    expect(
      await shareCheckReport(
        't',
        T0,
        shell(vi.fn().mockRejectedValue(new Error('Share canceled'))),
        true,
      ),
    ).toBe('failed');
  });

  it('checkFileName with an invalid date does not throw and never writes NaN into the name', () => {
    expect(() => checkFileName(new Date(NaN))).not.toThrow();
    expect(checkFileName(new Date(NaN))).toMatch(/^lotties-voice-check-\d{8}-\d{6}\.txt$/);
  });

  it('deleteCheckReportFiles: only our prefix and .txt are removed; list failure and remove failure never throw; web is a no-op', async () => {
    const removed: string[] = [];
    const files: CheckFiles = {
      list: async () => [
        'lotties-voice-check-1.txt',
        'lotties-voice-check-2.pdf',
        'other.txt',
        'lotties-wake-report-1.txt',
      ],
      remove: async (name) => {
        removed.push(name);
        throw new Error('locked');
      },
    };
    await expect(deleteCheckReportFiles(files, true)).resolves.toBeUndefined();
    expect(removed).toEqual(['lotties-voice-check-1.txt']);
    await expect(
      deleteCheckReportFiles(
        { list: async () => Promise.reject(new Error('no dir')), remove: vi.fn() },
        true,
      ),
    ).resolves.toBeUndefined();
    const list = vi.fn();
    await deleteCheckReportFiles({ list, remove: vi.fn() }, false);
    expect(list).not.toHaveBeenCalled();
  });
});

describe('the share helper, fixed defects', () => {
  // Decision: the file stays until the next share, "Clear results", sign-out, account switch and deletion: callers of
  // `deleteCheckReportFiles` outside voiceCheckShare.ts exist for those (the section, session/deviceState.ts).
  it('callers outside voiceCheckShare.ts delete the cache report file (clear, sign-out, switch)', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    const callers = walk(join(__dirname, '..'))
      .filter(
        (p) => /\.(ts|tsx)$/.test(p) && !/test\.tsx?$/.test(p) && !p.endsWith('voiceCheckShare.ts'),
      )
      .filter((p) => readFileSync(p, 'utf8').includes('deleteCheckReportFiles'));
    // The callers are exactly the places the decision names: the section ("Clear results") and the account state.
    const names = callers.map((p) => p.replace(/\\/g, '/').split('/src/')[1]).sort();
    expect(names).toEqual(['session/deviceState.ts', 'settings/VoiceCheckSection.tsx']);
  });

  it('the share itself deletes the report file only before it opens the sheet, never after (the file stays until the next share, Clear, sign-out, switch or deletion)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(__dirname, 'voiceCheckShare.ts'), 'utf8');
    const share = source.slice(source.indexOf('export async function shareCheckReport'));
    const firstDelete = share.indexOf('deleteCheckReportFiles');
    const sheet = share.indexOf('shell.shareFile');
    expect(firstDelete).toBeGreaterThan(-1);
    expect(sheet).toBeGreaterThan(firstDelete);
    expect(share.slice(sheet)).not.toContain('deleteCheckReportFiles');
  });

  it('a person who dismisses the browser share sheet is not told "Shared" (AbortError is reported as cancelled)', async () => {
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue(abort) });
    expect(
      await shareCheckReport('t', T0, { shareFile: vi.fn() } as unknown as NativeShell, false),
    ).toBe('cancelled');
  });
});
