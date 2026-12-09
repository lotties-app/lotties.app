import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '../AppRoutes';
import type { BabyRoutineDb } from '../db/database';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { wakeWordEnabled, wakeWordFlagOn, wakeWordOffered } from './featureFlag';

/*
 * The wake word mode is compiled only with VITE_WAKE_WORD=true (docs/design/51-wake-word.md section 8, T4), which no
 * build sets today (not code/web/.env.native): this build (the tests run without the flag) has no wake host in the
 * shell, no Settings choice and no clean-up code, and the app's static import graph never reaches wakeWord/. Every
 * reach into it is a dynamic import behind the inline build-time comparison, so Vite drops the chunks.
 */

const SRC = path.resolve(__dirname, '..');
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;

function resolveLocal(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec.split('?')[0]);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // next candidate
    }
  }
  return null;
}

function staticGraph(entry: string): string[] {
  const files = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(ts|tsx)$/.test(file)) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(STATIC_IMPORT)) {
      if (!match[1].startsWith('.')) continue;
      const resolved = resolveLocal(file, match[1]);
      if (resolved) queue.push(resolved);
    }
  }
  return [...files].map((file) => path.relative(SRC, file).replace(/\\/g, '/'));
}

const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8');

/** Files outside wakeWord/ that reach into it, and how. */
const GUARDED: readonly { file: string; target: string; kind: 'lazy' | 'import' }[] = [
  { file: 'layout/AppShell.tsx', target: '../wakeWord/HandsFreeWakeHost', kind: 'lazy' },
  { file: 'voiceLab/VoiceTestSetting.tsx', target: '../wakeWord/WakeWordSetting', kind: 'lazy' },
  { file: 'session/endSession.ts', target: '../wakeWord/wakeSignOut', kind: 'import' },
  { file: 'session/deviceState.ts', target: '../wakeWord/wakeSettings', kind: 'import' },
  // Design 51 17.11: the iPhone wake test build's cycle log goes with the account's other device state.
  { file: 'session/deviceState.ts', target: '../wakeWord/wakeSignOut', kind: 'import' },
  { file: 'voiceLab/useWakeMicHold.ts', target: '../wakeWord/wakeActivity', kind: 'import' },
  // Design 51 T13: the lock screen widget's Speak pauses a running session for its one command.
  { file: 'voiceLab/useHandsFree.ts', target: '../wakeWord/wakeLoan', kind: 'import' },
  { file: 'voiceLab/VoiceLabPage.tsx', target: '../wakeWord/WakeLab', kind: 'lazy' },
  // T10 (design 51 section 17, D4): sign-out and an ended session drain the iOS queue before counting.
  { file: 'session/useSignOut.ts', target: '../wakeWord/iosQueueHost', kind: 'import' },
  { file: 'auth/useEndedSessionUnsynced.ts', target: '../wakeWord/iosQueueHost', kind: 'import' },
];

describe('the wake word switch', () => {
  it('is on only for the exact value true, and off in this build', () => {
    expect(wakeWordFlagOn({ VITE_WAKE_WORD: 'true' })).toBe(true);
    expect(wakeWordFlagOn({ VITE_WAKE_WORD: '1' })).toBe(false);
    expect(wakeWordFlagOn({})).toBe(false);
    expect(wakeWordEnabled()).toBe(false);
    expect(wakeWordOffered()).toBe(false);
  });

  it('is not set in the phone builds (code/web/.env.native)', () => {
    const native = readFileSync(path.resolve(SRC, '..', '.env.native'), 'utf8');
    expect(native).not.toMatch(/^\s*VITE_WAKE_WORD\s*=\s*\S/m);
  });

  it('keeps wakeWord/ out of the app entry', () => {
    const reached = staticGraph(path.join(SRC, 'main.tsx'));
    expect(reached.length).toBeGreaterThan(50);
    expect(reached.filter((file) => file.startsWith('wakeWord/'))).toEqual([]);
    // The native contract (Android plugin, iOS WebKit platform) is reached only from wakeWord/.
    expect(reached.filter((file) => /^platform\/wakeWord/.test(file))).toEqual([]);
  });

  it('lists every file outside wakeWord/ that loads it (no unguarded lazy reach)', () => {
    const outside: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const rel = path.relative(SRC, full).replace(/\\/g, '/');
          if (!rel.startsWith('wakeWord/') && /import\('(\.{1,2}\/)+wakeWord\//.test(read(rel))) {
            outside.push(rel);
          }
        }
      }
    };
    walk(SRC);
    expect(outside.sort()).toEqual([...new Set(GUARDED.map((g) => g.file))].sort());
  });

  it('reaches wakeWord/ only behind the inline build-time comparison', () => {
    for (const { file, target, kind } of GUARDED) {
      const text = read(file);
      const pattern =
        kind === 'lazy'
          ? String.raw`import\.meta\.env\.VITE_WAKE_WORD === 'true'\s*\?\s*lazy\(\(\) => import\('${target}'\)\)\s*:\s*null`
          : String.raw`import\.meta\.env\.VITE_WAKE_WORD !== 'true'\)\s*return;[\s\S]*?import\('${target}'\)|import\.meta\.env\.VITE_WAKE_WORD === 'true'\) \{\s*void import\('${target}'\)`;
      expect(new RegExp(pattern).test(text), file).toBe(true);
    }
    // The voice commands page shows the wake word tab only behind the same comparison.
    expect(read('assistants/VoiceCommandsScreen.tsx')).toMatch(
      /const wakeHere = \(\) =>\s*import\.meta\.env\.VITE_WAKE_WORD === 'true' &&\s*isNativeApp\(\) &&\s*\(nativePlatform\(\) === 'android' \|\| nativePlatform\(\) === 'ios'\);/,
    );
    // No file outside wakeWord/ imports it statically.
    const outside = staticGraph(path.join(SRC, 'main.tsx'))
      .filter((file) => /\.(ts|tsx)$/.test(file) && !file.startsWith('wakeWord/'))
      .filter((file) => /from '(\.{1,2}\/)+wakeWord\//.test(read(file)));
    expect(outside).toEqual([]);
  });
});

describe('a build without the wake word mode', () => {
  let db: BabyRoutineDb;

  beforeEach(() => {
    db = testDatabase();
  });

  afterEach(async () => {
    await settleSync();
    await db.delete();
  });

  it('shows no wake state line in the shell and no wake choice in Settings', async () => {
    await seedBaby(db);
    renderWithDb(db, <AppRoutes />, { route: '/settings' });
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
    await settleSync();
    expect(screen.queryByTestId('wake-status')).toBeNull();
    expect(screen.queryByTestId('wake-stop-notice')).toBeNull();
    expect(screen.queryByTestId('wake-word-setting')).toBeNull();
    expect(screen.queryByText(/Listen for/)).toBeNull();
  });
});
