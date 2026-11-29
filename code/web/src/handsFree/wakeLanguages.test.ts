import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  modelPinFiles,
  pinProblem,
  selection,
  wakeModelFileName,
} from '../../scripts/fetch-wake-model.mjs';
import { commandGrammar } from './commandGrammar';
import {
  WAKE_CONFIG,
  WAKE_CONFIGS,
  WAKE_LANGUAGE_FILES,
  WAKE_LANGUAGES,
  WAKE_MODEL,
  WAKE_MODELS,
  type WakeConfig,
  wakeConfigProblems,
  wakeGrammarWords,
  wakeModelPath,
  wakeModelPathFor,
} from './wakeConfig';
import { wakeLanguageData, wakeLanguageFor } from './wakeLanguage';

/*
 * The wake data per language (docs/design/51-wake-word.md section 16): the language index, the English wake config
 * and pin (vosk-model-small-en-us-0.15), how a host picks a language, and the image wiring of the second model. The
 * vocabulary of each model is checked by .github/workflows/wake-model-check.yml, not here.
 */

const here = import.meta.dirname;
const EN = WAKE_CONFIGS.en;
const clone = (): WakeConfig => structuredClone(EN);

describe('wakeLanguages.json', () => {
  it('names the files of every wake language, each for its own language and pin', () => {
    expect(Object.keys(WAKE_LANGUAGE_FILES)).toEqual([...WAKE_LANGUAGES]);
    for (const language of WAKE_LANGUAGES) {
      const files = WAKE_LANGUAGE_FILES[language];
      const read = (name: string) => JSON.parse(readFileSync(resolve(here, name), 'utf8'));
      expect(read(files.config)).toEqual(WAKE_CONFIGS[language]);
      expect(read(files.model)).toEqual(WAKE_MODELS[language]);
      expect(read(files.commandGrammar)).toEqual(commandGrammar(language));
      expect(WAKE_CONFIGS[language].language).toBe(language);
      expect(WAKE_CONFIGS[language].model).toBe(WAKE_MODELS[language].name);
    }
  });

  it('keeps pt-BR in its first files, unchanged for every caller that read them', () => {
    expect(WAKE_LANGUAGE_FILES['pt-BR']).toEqual({
      config: 'wakeConfig.json',
      model: 'wakeModel.json',
      commandGrammar: 'commandGrammar.json',
    });
    expect(WAKE_CONFIG).toBe(WAKE_CONFIGS['pt-BR']);
    expect(WAKE_MODEL).toBe(WAKE_MODELS['pt-BR']);
  });

  it('is what the fetch script and the CI check read', () => {
    expect(modelPinFiles().map(([language, file]) => [language, file.replace(/\\/g, '/')])).toEqual(
      WAKE_LANGUAGES.map((language) => [
        language,
        expect.stringMatching(new RegExp(`/handsFree/${WAKE_LANGUAGE_FILES[language].model}$`)),
      ]),
    );
    const check = readFileSync(resolve(here, '..', '..', 'scripts', 'wake-model-check.py'), 'utf8');
    expect(check).toContain('"wakeLanguages.json"');
  });
});

describe('wakeConfig.en.json', () => {
  it('is usable as committed', () => {
    expect(wakeConfigProblems(EN)).toEqual([]);
  });

  it('listens for in-vocabulary stand-ins of "Lotties" (CI: "lotties" and "lottie\'s" are not in the model)', () => {
    expect(EN.spokenWakeWord).toBe('lotties');
    expect(EN.wake.phrases).toEqual(['lottie', 'lot ease', 'hey lottie', 'ask lottie']);
    expect(EN.recognized.spellings).toContain('lotties');
    expect(EN.recognized.askForms).toEqual(['ask', 'tell']);
    for (const phrase of EN.wake.phrases) {
      expect(phrase.split(' '), phrase).not.toContain(EN.spokenWakeWord);
    }
  });

  it('keeps the garbage path and adds near misses that must win over the wake phrases', () => {
    expect(EN.garbage.word).toBe('[unk]');
    expect(EN.garbage.distractors).toEqual(
      expect.arrayContaining([
        'lots of',
        'a lot of',
        'lot is',
        'a lot easier',
        'latte',
        'lotte',
        'potty',
      ]),
    );
    for (const phrase of EN.garbage.distractors) expect(EN.wake.phrases).not.toContain(phrase);
  });

  it('asks for a spoken "yes" and has the same thresholds and limits as pt-BR', () => {
    expect(EN.confirm).toEqual({
      yes: ['yes', 'yeah', 'confirm'],
      no: ['no', 'nope'],
      listenMs: 4000,
    });
    const { language, model, spokenWakeWord, wake, recognized, garbage, confirm, ...rest } = EN;
    const pt = WAKE_CONFIGS['pt-BR'];
    expect({ ...wake, phrases: [] }).toEqual({ ...pt.wake, phrases: [] });
    expect(rest).toEqual({
      version: pt.version,
      audio: pt.audio,
      command: pt.command,
      session: pt.session,
    });
    expect([language, model, spokenWakeWord, recognized, garbage, confirm]).toBeTruthy();
  });

  it('lists every grammar word once, the words the CI vocabulary check looks up', () => {
    expect(wakeGrammarWords(EN)).toEqual([
      'lottie',
      'lot',
      'ease',
      'hey',
      'ask',
      '[unk]',
      'lots',
      'of',
      'a',
      'is',
      'easier',
      'lotte',
      'latte',
      'lattes',
      'lotion',
      'lottery',
      'lotto',
      'potty',
      'naughty',
      'body',
      'dotty',
      'charlotte',
      'yes',
      'yeah',
      'confirm',
      'no',
      'nope',
    ]);
  });

  it.each([
    [
      'the spoken word as a wake phrase',
      (c: WakeConfig) => c.wake.phrases.push('lotties'),
      'must not use',
    ],
    ['a pt-BR accent in English', (c: WakeConfig) => c.wake.phrases.push('lótis'), 'lower-case'],
    ['two apostrophes', (c: WakeConfig) => c.wake.phrases.push("lottie''s"), 'lower-case'],
    ['a capital letter', (c: WakeConfig) => c.wake.phrases.push('Lottie'), 'lower-case'],
    ['the pt-BR model', (c: WakeConfig) => (c.model = WAKE_MODELS['pt-BR'].name), 'pinned model'],
    ['a language without wake mode', (c: WakeConfig) => (c.language = 'es'), 'language must be'],
    [
      'a yes word that is also a wake phrase',
      (c: WakeConfig) => c.confirm.yes.push('lottie'),
      'also a wake phrase',
    ],
    [
      'a distractor that is a wake phrase',
      (c: WakeConfig) => c.garbage.distractors.push('lottie'),
      'also a wake phrase',
    ],
    [
      'spellings without "lotties"',
      (c: WakeConfig) => (c.recognized.spellings = ['lottie']),
      'must hold "lotties"',
    ],
  ])('refuses %s', (_label, change, message) => {
    const c = clone();
    change(c);
    expect(wakeConfigProblems(c, WAKE_MODELS.en).join('\n')).toContain(message);
  });

  it('accepts an English word with one inner apostrophe (the model writes possessives so)', () => {
    const c = clone();
    c.garbage.distractors.push("lottie's");
    expect(wakeConfigProblems(c)).toEqual([]);
  });
});

describe('wakeModel.en.json', () => {
  it('pins the small US English model under Apache-2.0, as its author lists it, with the hash CI printed', () => {
    expect(WAKE_MODELS.en).toEqual({
      name: 'vosk-model-small-en-us-0.15',
      url: 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip',
      bytes: 41_205_931,
      md5: '09ab50ccd62b674cbaa231b825f9c1cb',
      sha256: '30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498',
      license: 'Apache-2.0',
      licenseSource: 'https://alphacephei.com/vosk/models',
      checksumSource: 'https://alphacephei.com/vosk/models/model-list.json',
    });
    expect(pinProblem(WAKE_MODELS.en)).toBeNull();
  });

  it('is served at its own path, by the same rule as the fetch script', () => {
    expect(wakeModelPathFor('en')).toBe('models/wake/vosk-model-small-en-us-0.15-30f26242c4eb.zip');
    expect(wakeModelPathFor('en')).toBe(`models/wake/${wakeModelFileName(WAKE_MODELS.en)}`);
    expect(wakeModelPathFor('pt-BR')).toBe(wakeModelPath());
    expect(wakeModelPathFor('pt-BR')).not.toBe(wakeModelPathFor('en'));
  });
});

describe('fetch-wake-model.mjs: which languages', () => {
  const known = ['pt-BR', 'en'];
  it('fetches every language by default, or the ones named', () => {
    expect(selection(['--out', 'x'], known)).toEqual({ languages: known, url: '' });
    expect(selection(['--out', 'x', '--language', 'en'], known)).toEqual({
      languages: ['en'],
      url: '',
    });
  });

  it('takes a mirror only for exactly one language; an empty mirror is none', () => {
    expect(selection(['--language', 'en', '--url', 'https://m.test/en.zip'], known)).toEqual({
      languages: ['en'],
      url: 'https://m.test/en.zip',
    });
    expect(selection(['--language', 'pt-BR', '--url', ''], known)).toEqual({
      languages: ['pt-BR'],
      url: '',
    });
    expect(selection(['--url', 'https://m.test/x.zip'], known).problem).toContain('exactly one');
    expect(selection(['--language', 'es'], known).problem).toContain('unknown language');
  });
});

describe('how a host picks the wake data of a language (design 51 section 16.5)', () => {
  it.each([
    ['pt-BR', 'pt-BR'],
    ['pt_BR', 'pt-BR'],
    ['en', 'en'],
    ['en-GB', 'en'],
    ['en_AU', 'en'],
    ['pt-PT', null],
    ['pt', null],
    ['es', null],
    ['', null],
  ])('%s -> %s', (tag, language) => {
    expect(wakeLanguageFor(tag)).toBe(language);
  });

  it('gives one consistent set per language: config, pin, served path, grammar and recogniser tag', () => {
    for (const language of WAKE_LANGUAGES) {
      const data = wakeLanguageData(language, ['en-GB', 'pt-BR']);
      expect(data.config).toBe(WAKE_CONFIGS[language]);
      expect(data.model).toBe(WAKE_MODELS[language]);
      expect(data.modelPath).toBe(wakeModelPathFor(language));
      expect(data.commandGrammar.language).toBe(language);
      expect(data.commandGrammar.model).toBe(data.model.name);
      expect(data.config.model).toBe(data.model.name);
    }
    expect(wakeLanguageData('en', ['pt-BR', 'en-GB']).recognizerTag).toBe('en-GB');
    expect(wakeLanguageData('en', ['pt-BR']).recognizerTag).toBe('en-US');
    expect(wakeLanguageData('pt-BR', ['en-GB']).recognizerTag).toBe('pt-BR');
    expect(wakeLanguageData('en').spokenWakeWord).toBe('lotties');
    expect(wakeLanguageData('pt-BR').spokenWakeWord).toBe('lótis');
  });
});

/* The image wiring can only be reviewed by eye on the development machine (no Docker there). */
describe('web image wiring of the English model', () => {
  const root = resolve(here, '..', '..', '..', '..');
  const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

  it('fetches both models in the opt-in stage, each with its own mirror', () => {
    const dockerfile = read('code/web/Dockerfile');
    const stage = dockerfile.slice(
      dockerfile.indexOf('AS wake-model'),
      dockerfile.indexOf('AS build'),
    );
    expect(stage).toContain('ARG WAKE_MODEL_EN_URL=""');
    expect(stage).toContain(
      'COPY src/handsFree/wakeLanguages.json src/handsFree/wakeModel.json src/handsFree/wakeModel.en.json src/handsFree/',
    );
    expect(stage).toContain('--language pt-BR --url "$WAKE_MODEL_URL"');
    expect(stage).toContain('--language en --url "$WAKE_MODEL_EN_URL"');
  });

  it('passes the English mirror through compose, the env example and the home lab script', () => {
    expect(read('docker-compose.yml')).toContain('WAKE_MODEL_EN_URL: ${WAKE_MODEL_EN_URL:-}');
    expect(read('.env.example')).toMatch(/^WAKE_MODEL_EN_URL=$/m);
    expect(read('deploy/homelab/deploy.sh')).toContain(
      '--build-arg "WAKE_MODEL_EN_URL=$WAKE_MODEL_EN_URL"',
    );
    expect(read('docs/DEPLOY.md')).toContain('`WAKE_MODEL_EN_URL`');
  });

  it('serves the English file name under the nginx rule of the wake models', () => {
    const name = wakeModelFileName(WAKE_MODELS.en) ?? '';
    expect(`/models/wake/${name}`).toMatch(/^\/models\/wake\/[a-z0-9.-]+\.zip$/);
    expect(existsSync(resolve(root, 'code', 'web', 'public', 'models', 'wake'))).toBe(false);
  });
});
