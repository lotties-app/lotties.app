import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentProblem, pinProblem, wakeModelFileName } from '../../scripts/fetch-wake-model.mjs';
import {
  WAKE_CONFIG,
  WAKE_MODEL,
  type WakeConfig,
  wakeConfigProblems,
  wakeGrammarWords,
  wakeModelPath,
} from './wakeConfig';

/*
 * The wake word data (docs/design/51-wake-word.md sections 2.3, 4.1 and 8 T2): the owner's spellings (Q1), the garbage
 * path, the yes/no words and the limits the design states, plus the model pin the web image serves. Whether each word
 * is in the real model's vocabulary is checked by .github/workflows/wake-model-check.yml, not here.
 */

const clone = (): WakeConfig => structuredClone(WAKE_CONFIG);

describe('wakeConfig.json', () => {
  it('is usable as committed', () => {
    expect(wakeConfigProblems()).toEqual([]);
  });

  it('holds the spellings the owner accepted (Q1), never "lótis" itself', () => {
    expect(WAKE_CONFIG.spokenWakeWord).toBe('lótis');
    expect(WAKE_CONFIG.wake.phrases).toEqual([
      'lotes',
      'lótus',
      'peça ao lotes',
      'pede pro lotes',
      'pede ao lotes',
    ]);
  });

  it('keeps the garbage path, the confirmation words and the starting limits of the design', () => {
    expect(WAKE_CONFIG.garbage).toEqual({ word: '[unk]', distractors: [] });
    expect(WAKE_CONFIG.confirm).toEqual({
      yes: ['sim', 'pode', 'confirmo'],
      no: ['não'],
      listenMs: 4000,
    });
    expect(WAKE_CONFIG.wake.confidenceMin).toBe(0.8);
    expect(WAKE_CONFIG.wake.adaptive).toEqual({
      raiseBy: 0.1,
      gateOpenShare: 0.8,
      windowMs: 60_000,
    });
    expect(WAKE_CONFIG.wake.commandStartWindowMs).toBe(1500);
    expect(WAKE_CONFIG.wake.toneAfterSilenceMs).toBe(1000);
    expect(WAKE_CONFIG.wake.afterToneWindowMs).toBe(5000);
    expect(WAKE_CONFIG.audio).toEqual({
      sampleRateHz: 16_000,
      ringBufferMs: 3000,
      gate: { openAboveNoiseDb: 6, openForMs: 150, preRollMs: 500 },
    });
    expect(WAKE_CONFIG.command).toEqual({ maxMs: 8000, pageAnswerTimeoutMs: 3000 });
    expect(WAKE_CONFIG.session).toEqual({
      defaultLimitHours: 12,
      limitChoicesHours: [2, 4, 8, 12],
      allowUntilStopped: true,
      pauseMinutes: 30,
      stopBelowBatteryPercent: 15,
    });
  });

  it('holds how the command recogniser writes "lótis" (parser only, never grammar words)', () => {
    expect(WAKE_CONFIG.recognized.spellings).toContain('lótis');
    expect(WAKE_CONFIG.recognized.askForms).toEqual([
      'peça ao',
      'peça pro',
      'peça pra',
      'pede ao',
      'pede pro',
      'pede pra',
    ]);
    for (const spelling of WAKE_CONFIG.recognized.spellings) {
      if (!WAKE_CONFIG.wake.phrases.includes(spelling)) {
        expect(wakeGrammarWords()).not.toContain(spelling);
      }
    }
  });

  it('lists every grammar word once, the words the CI vocabulary check looks up', () => {
    expect(wakeGrammarWords()).toEqual([
      'lotes',
      'lótus',
      'peça',
      'ao',
      'pede',
      'pro',
      '[unk]',
      'sim',
      'pode',
      'confirmo',
      'não',
    ]);
  });

  it.each([
    [
      'the spoken word as a spelling',
      (c: WakeConfig) => c.wake.phrases.push('peça ao lótis'),
      'not in the model',
    ],
    ['an upper-case spelling', (c: WakeConfig) => c.wake.phrases.push('Lotes'), 'lower-case'],
    ['a double space', (c: WakeConfig) => c.wake.phrases.push('peça  ao lotes'), 'single spaces'],
    ['a decomposed accent', (c: WakeConfig) => c.wake.phrases.push('lótus'), 'NFC'],
    ['a duplicate spelling', (c: WakeConfig) => c.wake.phrases.push('lotes'), 'duplicate'],
    ['no spelling', (c: WakeConfig) => (c.wake.phrases = []), 'wake.phrases is empty'],
    ['another garbage word', (c: WakeConfig) => (c.garbage.word = 'unk'), '[unk]'],
    [
      'a wake phrase as distractor',
      (c: WakeConfig) => c.garbage.distractors.push('lotes'),
      'also a wake phrase',
    ],
    ['a word both yes and no', (c: WakeConfig) => c.confirm.no.push('sim'), 'both yes and no'],
    ['no yes word', (c: WakeConfig) => (c.confirm.yes = []), 'confirm.yes is empty'],
    ['a threshold above 1', (c: WakeConfig) => (c.wake.confidenceMin = 1.2), 'confidenceMin'],
    ['a rise past 1', (c: WakeConfig) => (c.wake.adaptive.raiseBy = 0.3), 'raiseBy'],
    ['a tone after the window', (c: WakeConfig) => (c.wake.toneAfterSilenceMs = 2000), 'shorter'],
    ['another sample rate', (c: WakeConfig) => (c.audio.sampleRateHz = 8000), '16000'],
    [
      'a pre-roll longer than the buffer',
      (c: WakeConfig) => (c.audio.gate.preRollMs = 4000),
      'ringBufferMs',
    ],
    ['a default limit not offered', (c: WakeConfig) => (c.session.defaultLimitHours = 6), 'one of'],
    ['unsorted limits', (c: WakeConfig) => (c.session.limitChoicesHours = [4, 2]), 'increasing'],
    ['another model', (c: WakeConfig) => (c.model = 'vosk-model-pt-fb-v0.1.1'), 'pinned model'],
    [
      'recognised spellings without the spoken word',
      (c: WakeConfig) => (c.recognized.spellings = ['lotes']),
      'must hold "lótis"',
    ],
    [
      'a recognised spelling of two words',
      (c: WakeConfig) => c.recognized.spellings.push('lo tis'),
      'not one word',
    ],
    [
      'an upper-case ask form',
      (c: WakeConfig) => c.recognized.askForms.push('Peça ao'),
      'recognized.askForms',
    ],
  ])('refuses %s', (_label, change, message) => {
    const c = clone();
    change(c);
    expect(wakeConfigProblems(c).join('\n')).toContain(message);
  });
});

describe('wakeModel.json', () => {
  it('pins the small Portuguese model under Apache-2.0, as its author lists it', () => {
    expect(WAKE_MODEL).toMatchObject({
      name: 'vosk-model-small-pt-0.3',
      url: 'https://alphacephei.com/vosk/models/vosk-model-small-pt-0.3.zip',
      bytes: 32_453_112,
      md5: '458c69371c5a0b9ab6ee8fa417bf89da',
      license: 'Apache-2.0',
    });
  });

  it('refuses a malformed hash but accepts "not pinned yet"', () => {
    expect(wakeConfigProblems(WAKE_CONFIG, { ...WAKE_MODEL, sha256: null })).toEqual([]);
    expect(wakeConfigProblems(WAKE_CONFIG, { ...WAKE_MODEL, sha256: 'ABC' }).join()).toContain(
      'sha256',
    );
    expect(
      wakeConfigProblems(WAKE_CONFIG, { ...WAKE_MODEL, url: 'http://x.test/m.zip' }).join(),
    ).toContain('https');
  });

  it('serves the file at a path that changes with its content, by the same rule as the fetch script', () => {
    const sha256 = 'ab'.repeat(32);
    const pin = { name: WAKE_MODEL.name, sha256 };
    expect(wakeModelPath(pin)).toBe('models/wake/vosk-model-small-pt-0.3-abababababab.zip');
    expect(wakeModelPath(pin)).toBe(`models/wake/${wakeModelFileName(pin)}`);
    expect(wakeModelPath({ ...pin, sha256: null })).toBeNull();
    expect(wakeModelFileName({ ...pin, sha256: null })).toBeNull();
  });
});

describe('fetch-wake-model.mjs', () => {
  const bytes = Buffer.from('not a model');
  const pin = {
    name: 'vosk-model-small-pt-0.3',
    bytes: bytes.length,
    md5: createHash('md5').update(bytes).digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };

  it('refuses to serve a model that is not pinned', () => {
    expect(pinProblem({ ...pin, sha256: null })).toContain('not pinned');
    expect(pinProblem({ ...pin, sha256: 'xyz' })).toContain('sha256');
    expect(pinProblem({ ...pin, md5: '' })).toContain('md5');
    expect(pinProblem({ ...pin, name: '../x' })).toContain('name');
    expect(pinProblem(pin)).toBeNull();
  });

  it('accepts only the exact bytes: size, published MD5 and pinned SHA-256', () => {
    expect(contentProblem(pin, bytes)).toBeNull();
    expect(contentProblem(pin, Buffer.from('not a modem'))).toContain('checksum mismatch');
    expect(contentProblem({ ...pin, bytes: pin.bytes + 1 }, bytes)).toContain('checksum mismatch');
  });

  it('reads the committed pin as the app does', () => {
    const problem = pinProblem(WAKE_MODEL);
    if (WAKE_MODEL.sha256 === null) expect(problem).toContain('not pinned');
    else expect(problem).toBeNull();
  });
});

/*
 * The image wiring can only be reviewed by eye on the development machine (no Docker or nginx there): these pin the
 * parts that keep the model out of the phone apps' bundle and the precache, opt-in, and cached as immutable.
 */
describe('web image wiring', () => {
  const web = resolve(import.meta.dirname, '..', '..');
  const read = (path: string) => readFileSync(resolve(web, path), 'utf8');

  it('fetches the model in its own opt-in stage and copies it next to the app, not into the Vite output', () => {
    const dockerfile = read('Dockerfile');
    const stage = dockerfile.slice(
      dockerfile.indexOf('AS wake-model'),
      dockerfile.indexOf('AS build'),
    );
    expect(stage).toContain('ARG WAKE_MODEL=""');
    expect(stage).toContain('node scripts/fetch-wake-model.mjs --out /out');
    expect(stage).toContain('WAKE_MODEL must be true or empty');
    expect(dockerfile).toContain('COPY --from=wake-model /out/ /usr/share/nginx/html/models/wake/');
    expect(dockerfile.slice(dockerfile.indexOf('AS build'))).not.toContain('fetch-wake-model');
    expect(existsSync(resolve(web, 'public', 'models', 'wake'))).toBe(false);
  });

  it('serves it immutable from /models/, never as the app shell, never precached', () => {
    const nginx = read('nginx.conf');
    expect(nginx).toMatch(
      /~\^\/models\/wake\/\[a-z0-9\.-\]\+\\\.zip\$\s+"public, max-age=31536000, immutable";/,
    );
    expect(nginx).toMatch(/location \/models\/ \{\s+try_files \$uri =404;/);
    expect(nginx).not.toMatch(/gzip_types[^;]*application\/zip/);
    expect(read('vite.config.ts')).toContain("globIgnores: ['**/node_modules/**/*', 'models/**']");
  });
});
