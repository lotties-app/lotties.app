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
 * the runner. The wake word host (wakeWord/, docs/design/51-wake-word.md section 3.5) is its second caller and
 * writes only through `writeWake`, which claims first; its listen-only answer reaches no writer at all, and neither does
 * the measurement it feeds (wakeWord/wakeMeasure.ts, whose imports wakeMeasure.test.ts walks). The iOS queue's drain
 * (wakeWord/queueDrain.ts, design 51 section 17 D5) is its third caller and writes only through `drainWakeEntry`; the
 * iOS core (wakeWord/core/) never reaches the runner or the store.
 */

const SRC = path.resolve(__dirname, '..');
const FOLDERS = ['handsFree', 'voiceLab', 'voice', 'wakeWord', 'wakeWord/core'];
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
    expect(files).toContain('wakeWord/wakeHost.ts');
    expect(files).toContain('wakeWord/queueDrain.ts');
    expect(files).toContain('wakeWord/core/wakeCore.ts');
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

  it('is reached only from "Speak", the wake host and the iOS drain: the guided test, the parser and the core never import it', () => {
    const callers = sources()
      .filter(
        ({ file }) =>
          file !== RUNNER && /handsFreeRunner'/.test(readFileSync(path.join(SRC, file), 'utf8')),
      )
      .map(({ file }) => file);
    expect(callers).toEqual([
      'voiceLab/useHandsFree.ts',
      'wakeWord/queueDrain.ts',
      'wakeWord/wakeHost.ts',
    ]);
  });

  it('lets only the iOS drain call drainWakeEntry, which writes only what the shared predicate passes', () => {
    const importsOf = (file: string) =>
      (
        /import \{([^}]*)\} from '\.\.\/handsFree\/handsFreeRunner'/.exec(
          readFileSync(path.join(SRC, file), 'utf8'),
        )?.[1] ?? ''
      )
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name && !name.startsWith('type '));
    expect(importsOf('wakeWord/queueDrain.ts')).toEqual(['drainWakeEntry']);
    for (const file of ['voiceLab/useHandsFree.ts', 'wakeWord/wakeHost.ts']) {
      expect(importsOf(file), file).not.toContain('drainWakeEntry');
    }
    const runner = readFileSync(path.join(SRC, RUNNER), 'utf8');
    const body = runner.slice(runner.indexOf('export async function drainWakeEntry'));
    // Inside the write transaction: plan again at the spoken moment, then the predicate the projection shares.
    expect(body).toMatch(
      /const plan = planWake\(entry\.command, atSpokenMoment\(loaded, moment\)\);/,
    );
    expect(body).toMatch(
      /const check = drainCheck\(entry, plan, loaded\);\s*if \(check !== 'written'\) throw new DrainStop\(check\);/,
    );
    // An id that exists (also deleted) is never written again; the one created entry gets the entry id.
    expect(body.indexOf('await db.events.get(entry.id)')).toBeLessThan(body.indexOf('await run('));
    expect(body).toMatch(/return entry\.id;/);
    // The drain never passes the policy "ask before every write" (design 51 D5, D6).
    expect(body).not.toMatch(/confirmEveryWrite/);
    // Line endings normalised: a Windows checkout has CRLF and the slice below looks for a closing brace line.
    const queue = readFileSync(path.join(SRC, 'handsFree/wakeQueue.ts'), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    const check = queue.slice(queue.indexOf('export function drainCheck'));
    expect(check.slice(0, check.indexOf('\n}\n'))).not.toMatch(/confirmEveryWrite/);
    // The core decides and answers; it never imports the store, a write command or the runner.
    for (const name of ['wakeCore.ts', 'entry.ts', 'coreSpeechText.ts', 'coreContract.ts']) {
      const text = readFileSync(path.join(SRC, 'wakeWord/core', name), 'utf8');
      expect(text, name).not.toMatch(
        /from '[^']*(handsFreeRunner|\/db\/(?!models')|eventCommands|lastWrite|wakeSnapshot)'/,
      );
    }
  });

  it('lets the wake host write only through writeWake, after a claim, and listen-only through nothing', () => {
    const host = readFileSync(path.join(SRC, 'wakeWord/wakeHost.ts'), 'utf8');
    const fromRunner =
      /import \{([^}]*)\} from '\.\.\/handsFree\/handsFreeRunner'/.exec(host)?.[1] ?? '';
    const names = fromRunner
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name && !name.startsWith('type '));
    expect(names.sort()).toEqual(['planWakeHeard', 'writeWake']);
    const runner = readFileSync(path.join(SRC, RUNNER), 'utf8');
    // writeWake asks for the claim before its write transaction, and plans again inside it.
    const body = runner.slice(runner.indexOf('export async function writeWake'));
    expect(body.indexOf('await claim()')).toBeGreaterThan(0);
    expect(body.indexOf('await claim()')).toBeLessThan(body.indexOf('await run('));
    expect(body).toMatch(/if \(!samePlan\(expected, again\)\) throw new PlanChanged\(\)/);
    const listenOnly = readFileSync(path.join(SRC, 'wakeWord/listenOnly.ts'), 'utf8');
    expect(listenOnly).not.toMatch(/handsFreeRunner|\/db\/|eventCommands/);
    // The listen-only branch hands the utterance to the measurement (guided wake test, soak; design 51 section 6),
    // answers `ignored` and returns: no plan, no claim, no write after it.
    const branch = host.slice(host.indexOf('if (u.listenOnly || this.session?.listenOnly) {'));
    const listening = branch.slice(0, branch.indexOf('return;'));
    expect(listening).toMatch(/this\.o\.onListenOnly\?\.\(u\)/);
    expect(listening).toMatch(/await answerListenOnly\(this\.o\.platform, u\);\s*$/);
    expect(listening).not.toMatch(/writeWake|planWakeHeard|claim/);
  });
});
