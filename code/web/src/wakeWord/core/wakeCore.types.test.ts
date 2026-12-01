import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The first guard of docs/design/51-wake-word.md section 17 D3, run by `npm test`: the core's whole import graph
 * type-checks with the ES2022 library only and no ambient types (tsconfig.wake-core.json), so a DOM global, a Node
 * global or a built-in newer than iOS 16's JavaScriptCore (iterator helpers, Set algebra, Object.groupBy...) fails.
 */

const WEB = path.resolve(__dirname, '../../..');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

describe('the wake core type check (lib ES2022, no types)', () => {
  it('passes for the core entry and everything it imports', () => {
    let output = '';
    try {
      execFileSync(process.execPath, [tsc, '-p', path.join(WEB, 'tsconfig.wake-core.json')], {
        cwd: WEB,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      output = String((error as { stdout?: Buffer }).stdout ?? error);
    }
    expect(output).toBe('');
  }, 180_000);
});
