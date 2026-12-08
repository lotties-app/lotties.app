import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { wakeCoreBundleId } from './build-info';

/*
 * The wake word core for the iPhone's JavaScriptCore (docs/design/51-wake-word.md section 17, D3):
 * `npm run build:wake-core` builds src/wakeWord/core/entry.ts alone into one readable classic script,
 * dist-wake-core/lotties-wake-core.js (never inside dist/, gitignored), plus its SHA-256 in
 * lotties-wake-core.js.sha256. Library mode, IIFE, Safari 16 syntax, not minified so it can be read and scanned.
 * The script sets `globalThis.LottiesWakeCore`. Only the wake variant of the iOS app carries it.
 * wakeWord/core/wakeCore.bundle.test.ts builds it with this file and checks it.
 */

export const WAKE_CORE_DIR = 'dist-wake-core';
export const WAKE_CORE_FILE = 'lotties-wake-core.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * The build's name in `version().bundle`: LOTTIES_WAKE_CORE_ID, else the short commit, else "dev" (the app defines the
 * same name, vite.config.ts, so the page's voice phrases name this core: design 53 section 5.3).
 */
function bundleId(): string {
  return wakeCoreBundleId(process.env, () =>
    execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString(),
  );
}

/** Writes `<file>.sha256` ("<hex>  <file>") next to the script. */
function sha256File(): Plugin {
  return {
    name: 'lotties-wake-core-sha256',
    writeBundle(options) {
      const dir = options.dir ?? path.join(ROOT, WAKE_CORE_DIR);
      const file = path.join(dir, WAKE_CORE_FILE);
      const hex = createHash('sha256').update(readFileSync(file)).digest('hex');
      writeFileSync(`${file}.sha256`, `${hex}  ${WAKE_CORE_FILE}\n`);
    },
  };
}

export default defineConfig({
  root: ROOT,
  // No .env file is read: the core has no build-time values but its name.
  envDir: path.join(ROOT, 'src/wakeWord/core'),
  publicDir: false,
  cacheDir: '.vite-cache/wake-core',
  logLevel: 'warn',
  define: { __LOTTIES_WAKE_CORE_BUNDLE__: JSON.stringify(bundleId()) },
  plugins: [sha256File()],
  build: {
    outDir: WAKE_CORE_DIR,
    emptyOutDir: true,
    target: 'safari16',
    minify: false,
    sourcemap: false,
    copyPublicDir: false,
    reportCompressedSize: false,
    lib: {
      entry: path.join(ROOT, 'src/wakeWord/core/entry.ts'),
      formats: ['iife'],
      name: 'LottiesWakeCoreBundle',
      fileName: () => WAKE_CORE_FILE,
    },
  },
});
