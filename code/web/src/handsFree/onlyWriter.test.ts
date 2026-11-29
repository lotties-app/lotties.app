import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Guard of docs/design/49b-hands-free-logging.md section 4: hands-free writes events in one place only,
 * handsFreeRunner.ts, through the command layer's plan. No other source of the hands-free, voice-test or
 * parser folders writes to the local store or calls a write command of the app, and the runner itself
 * uses only create, the stop (an edit with the end), the app's own Pause and Resume commands (whose
 * result must equal the payload the rules checked) and the soft delete: never a finish, bottle level,
 * preset, tray or nursing command, nor the store or the outbox directly. The payload functions the rules
 * share with the Pause and Resume taps (timers/pausePayload.ts) are pure. The guided test never reaches
 * the runner.
 */

const SRC = path.resolve(__dirname, '..');
const FOLDERS = ['handsFree', 'voiceLab', 'voice'];
const RUNNER = 'handsFree/handsFreeRunner.ts';

function sources(): { file: string; text: string }[] {
  return FOLDERS.flatMap((folder) =>
    readdirSync(path.join(SRC, folder))
      .filter((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name))
      .map((name) => {
        const file = `${folder}/${name}`;
        return { file, text: readFileSync(path.join(SRC, file), 'utf8') };
      }),
  );
}

/** Commands of the app that write events or the outbox, and the store's own write calls. */
const WRITE_COMMANDS =
  /\b(createEvent|editEvent|stopEvent|finishEvent|deleteEvent|pauseTimer|resumeTimer|recordBottleLevel|startNursing|stopNursing|switchSide|runSleepAction|runTrayChoice|runPreset|undoPreset|logCrySpell|useNowCommands|usePresetActions|enqueueMutation|saveWithMutation|dropDeadUpserts)\b/;
const STORE_WRITES =
  /\bdb\.\w+\.(put|bulkPut|add|bulkAdd|update|bulkUpdate|bulkDelete|clear|delete)\(|\.modify\(/;
const WRITER_MODULES =
  /from '\.\.\/(db\/eventCommands|db\/outbox|presets\/actions|presets\/usePresetActions|now\/useNowCommands|now\/quickLog|now\/sleepToggle|now\/crySpell)'/;

describe('the only writer of hands-free', () => {
  it('finds the folders it guards', () => {
    const files = sources().map((s) => s.file);
    expect(files).toContain(RUNNER);
    expect(files).toContain('handsFree/handsFreeRules.ts');
    expect(files).toContain('voiceLab/VoiceLabPage.tsx');
    expect(files).toContain('voice/commandParser.ts');
  });

  it('is handsFreeRunner.ts: no other hands-free, voice test or parser source writes', () => {
    const writers = sources()
      .filter(({ file }) => file !== RUNNER)
      .filter(
        ({ text }) =>
          WRITE_COMMANDS.test(text) || STORE_WRITES.test(text) || WRITER_MODULES.test(text),
      )
      .map(({ file }) => file);
    expect(writers).toEqual([]);
  });

  it('writes only with create, the stop (an edit with the end), pause, resume and the soft delete', () => {
    const runner = readFileSync(path.join(SRC, RUNNER), 'utf8');
    const used = new Set([...runner.matchAll(new RegExp(WRITE_COMMANDS, 'g'))].map((m) => m[1]));
    expect([...used].sort()).toEqual([
      'createEvent',
      'deleteEvent',
      'editEvent',
      'pauseTimer',
      'resumeTimer',
    ]);
    expect(STORE_WRITES.test(runner)).toBe(false);
    // Every write it applies comes from the plan of the pure command layer.
    expect(runner).toContain("from './handsFreeRules'");
    expect(runner).toMatch(/planHandsFree\(/);
    // A pause or a resume writes exactly the payload the rules checked, or the transaction rolls back.
    expect(runner).toMatch(/!sameJson\(written\.payload, write\.payload\)\) \{\s*throw /);
  });

  it('shares only pure payload functions with the Pause and Resume taps', () => {
    const shared = readFileSync(path.join(SRC, 'timers/pausePayload.ts'), 'utf8');
    expect(WRITE_COMMANDS.test(shared) || STORE_WRITES.test(shared)).toBe(false);
    expect(shared).not.toMatch(/from '\.\.\/db\/(?!models')/);
    const rules = readFileSync(path.join(SRC, 'handsFree/handsFreeRules.ts'), 'utf8');
    expect(rules).toContain("from '../timers/pausePayload'");
  });

  it('is reached only from "Speak": the guided test and the parser never import it', () => {
    const callers = sources()
      .filter(
        ({ file }) =>
          file !== RUNNER && /handsFreeRunner'/.test(readFileSync(path.join(SRC, file), 'utf8')),
      )
      .map(({ file }) => file);
    expect(callers).toEqual(['voiceLab/useHandsFree.ts']);
  });
});
