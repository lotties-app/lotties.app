#!/usr/bin/env node
// Downloads the wake word mode's speech model (vosk-model-small-pt-0.3, Apache-2.0, docs/design/51-wake-word.md
// sections 2.5 and 8 T2) into a folder and verifies it against src/handsFree/wakeModel.json: the size and MD5 its
// author publishes and the SHA-256 Lotties pins. The web Dockerfile runs it in its own stage when WAKE_MODEL=true and
// copies the result to /usr/share/nginx/html/models/wake/, outside the Vite output: the file is never committed,
// never in the web dist the phone apps bundle, and never precached by the service worker.
//
//   node scripts/fetch-wake-model.mjs --out <dir>              download and verify; exit 1 on any failure
//   node scripts/fetch-wake-model.mjs --out <dir> --url <url>  same, from a mirror (WAKE_MODEL_URL); same checks
//
// A model without a pinned SHA-256 is refused: the pin comes from the wake-model-check workflow, which prints the
// computed hash after checking the published size and MD5 (docs/DEPLOY.md "Wake word model").

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MODEL_PIN_FILE = path.resolve(here, '..', 'src', 'handsFree', 'wakeModel.json');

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

/** The value after a flag, or undefined. */
function option(argv, flag) {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
}

function fail(message) {
  console.error(`fetch-wake-model: ${message}`);
  console.error(
    'See docs/DEPLOY.md "Wake word model" (build with WAKE_MODEL empty to leave the model out).',
  );
  process.exit(1);
}

async function main(argv) {
  const out = option(argv, '--out');
  if (!out) fail('usage: fetch-wake-model.mjs --out <dir> [--url <mirror>]');
  const pin = JSON.parse(readFileSync(MODEL_PIN_FILE, 'utf8'));
  const problem = pinProblem(pin);
  if (problem) fail(`${path.relative(process.cwd(), MODEL_PIN_FILE)}: ${problem}`);
  const url = option(argv, '--url') || pin.url;
  if (!/^https:\/\//.test(url)) fail(`refusing a non-https source: ${url}`);

  let bytes;
  try {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok) fail(`download failed: HTTP ${response.status} from ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    fail(`download failed (${error instanceof Error ? error.message : String(error)}) from ${url}`);
  }
  const mismatch = contentProblem(pin, bytes);
  if (mismatch) fail(mismatch);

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
  console.log(`fetch-wake-model: wrote ${target} (${bytes.length} bytes, md5 and sha256 verified)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
