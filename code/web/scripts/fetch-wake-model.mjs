#!/usr/bin/env node
// Downloads the wake word mode's speech models (one per language of src/handsFree/wakeLanguages.json: pt-BR
// vosk-model-small-pt-0.3, en vosk-model-small-en-us-0.15, both Apache-2.0; docs/design/51-wake-word.md sections 2.5,
// 8 T2 and 15) into a folder and verifies each against its pin (src/handsFree/wakeModel.json,
// src/handsFree/wakeModel.en.json): the size and MD5 its author publishes and the SHA-256 Lotties pins. The web
// Dockerfile runs it in its own stage when WAKE_MODEL=true and copies the result to /usr/share/nginx/html/models/wake/,
// outside the Vite output: the files are never committed, never in the web dist the phone apps bundle, and never
// precached by the service worker.
//
//   node scripts/fetch-wake-model.mjs --out <dir>                             every language; exit 1 on any failure
//   node scripts/fetch-wake-model.mjs --out <dir> --language en               one language (repeat for more)
//   node scripts/fetch-wake-model.mjs --out <dir> --language en --url <url>   one language from a mirror
//                                                                            (WAKE_MODEL_URL, WAKE_MODEL_EN_URL); same
//                                                                            checks; an empty --url is no mirror
//
// A model without a pinned SHA-256 is refused: the pin comes from the wake-model-check workflow, which prints the
// computed hash after checking the published size and MD5 (docs/DEPLOY.md "Wake word model").

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { modelWords, wakeWordsFileName, wordsFileText } from './wake-model-words.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HANDS_FREE = path.resolve(here, '..', 'src', 'handsFree');
export const LANGUAGES_FILE = path.resolve(HANDS_FREE, 'wakeLanguages.json');
/** The pt-BR pin (the first language). */
export const MODEL_PIN_FILE = path.resolve(HANDS_FREE, 'wakeModel.json');

/** The pin file of every language, in the order of wakeLanguages.json: `[[language, absolute path], ...]`. */
export function modelPinFiles() {
  const languages = JSON.parse(readFileSync(LANGUAGES_FILE, 'utf8'));
  return Object.entries(languages).map(([language, files]) => [
    language,
    path.resolve(HANDS_FREE, files.model),
  ]);
}

/** The served file name: the model name plus the first 12 hex digits of its SHA-256 (src/handsFree/wakeConfig.ts). */
export function wakeModelFileName(pin) {
  if (!pin.sha256) return null;
  return `${pin.name}-${pin.sha256.slice(0, 12)}.zip`;
}

/** Why the pin cannot be used to serve the model, or null. */
export function pinProblem(pin) {
  if (!pin || typeof pin !== 'object') return 'the pin file is not an object';
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(pin.name ?? '')) return 'name is not a plain file name';
  if (!Number.isInteger(pin.bytes) || pin.bytes <= 0) return 'bytes is not a positive integer';
  if (!/^[0-9a-f]{32}$/.test(pin.md5 ?? '')) return 'md5 is not 32 lower-case hex digits';
  if (pin.sha256 === null || pin.sha256 === undefined) {
    return 'sha256 is not pinned yet: run the wake-model-check workflow and pin the hash it prints';
  }
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) return 'sha256 is not 64 lower-case hex digits';
  return null;
}

/** Why the downloaded bytes are not the pinned model, or null. */
export function contentProblem(pin, bytes) {
  const md5 = createHash('md5').update(bytes).digest('hex');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length === pin.bytes && md5 === pin.md5 && sha256 === pin.sha256) return null;
  return (
    `checksum mismatch: got ${bytes.length} bytes, md5 ${md5}, sha256 ${sha256}; ` +
    `expected ${pin.bytes} bytes, md5 ${pin.md5}, sha256 ${pin.sha256}`
  );
}

/**
 * Which languages to fetch and from where: every language of the index, or those named with `--language`; `--url`
 * (a mirror, empty = none) only with exactly one language. Returns `{ languages, url }` or `{ problem }`.
 */
export function selection(argv, known) {
  const named = argv.flatMap((arg, i) => (arg === '--language' ? [argv[i + 1]] : []));
  const unknown = named.filter((language) => !known.includes(language));
  if (unknown.length > 0)
    return { problem: `unknown language: ${unknown.join(', ')} (known: ${known.join(', ')})` };
  const languages = named.length > 0 ? [...new Set(named)] : known;
  const at = argv.indexOf('--url');
  const url = at >= 0 ? (argv[at + 1] ?? '') : '';
  if (at >= 0 && languages.length !== 1)
    return { problem: '--url is the mirror of one model: name exactly one --language' };
  return { languages, url };
}

/** The value after a flag, or undefined. */
function option(argv, flag) {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
}

function fail(message) {
  console.error(`fetch-wake-model: ${message}`);
  console.error(
    'See docs/DEPLOY.md "Wake word model" (build with WAKE_MODEL empty to leave the models out).',
  );
  process.exit(1);
}

async function fetchOne(language, pinFile, out, mirror) {
  const pin = JSON.parse(readFileSync(pinFile, 'utf8'));
  const problem = pinProblem(pin);
  if (problem) fail(`${language}: ${path.relative(process.cwd(), pinFile)}: ${problem}`);
  const url = mirror || pin.url;
  if (!/^https:\/\//.test(url)) fail(`${language}: refusing a non-https source: ${url}`);

  let bytes;
  try {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok) fail(`${language}: download failed: HTTP ${response.status} from ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    fail(
      `${language}: download failed (${error instanceof Error ? error.message : String(error)}) from ${url}`,
    );
  }
  const mismatch = contentProblem(pin, bytes);
  if (mismatch) fail(`${language}: ${mismatch}`);

  const target = path.resolve(out, wakeModelFileName(pin));
  const partial = `${target}.partial`;
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(partial, bytes);
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true });
    fail(`could not write ${target}: ${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(
    `fetch-wake-model: ${language}: wrote ${target} (${bytes.length} bytes, md5 and sha256 verified)`,
  );

  // The model's word list for the voice phrases admin screen (design 53 section 5.4, V8), from the verified bytes.
  const vocabulary = modelWords(bytes, pin.name);
  if (vocabulary.problem) fail(`${language}: word list: ${vocabulary.problem}`);
  const wordsTarget = path.resolve(out, wakeWordsFileName(pin));
  try {
    await writeFile(`${wordsTarget}.partial`, wordsFileText(vocabulary.words), 'utf8');
    await rename(`${wordsTarget}.partial`, wordsTarget);
  } catch (error) {
    await rm(`${wordsTarget}.partial`, { force: true });
    fail(`could not write ${wordsTarget}: ${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(
    `fetch-wake-model: ${language}: wrote ${wordsTarget} (${vocabulary.words.length} words from ${vocabulary.source})`,
  );
}

async function main(argv) {
  const out = option(argv, '--out');
  if (!out) fail('usage: fetch-wake-model.mjs --out <dir> [--language <lang>] [--url <mirror>]');
  const pins = new Map(modelPinFiles());
  const chosen = selection(argv, [...pins.keys()]);
  if (chosen.problem) fail(chosen.problem);
  for (const language of chosen.languages) {
    await fetchOne(language, pins.get(language), out, chosen.url);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
