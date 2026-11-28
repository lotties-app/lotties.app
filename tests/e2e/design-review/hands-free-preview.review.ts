import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * Captures hands-free logging (docs/design/49b-hands-free-logging.md) at 360 px from the developer-only
 * previews, in Portuguese by default: Settings > Experimental off, with the "it changed" line of an
 * earlier opt-in, the explainer and on; the Speak screen, a logged bottle with Undo, a refused medicine,
 * an undo and a second undo; the Now screen with its Hands-free button (the preview pretends to be the
 * phone app and the switch is on). Fails on horizontal page scroll. Credential-free (same server as
 * voice-lab-preview.config.ts, which also runs this file).
 *
 * Narrow it with HANDS_FREE_LOCALES=pt-BR,en HANDS_FREE_SCHEMES=light,dark.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.resolve(here, '..', '..', '..', 'docs', 'design', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const LOCALES = ['pt-BR', 'en'] as const;
const SCHEMES = ['light', 'dark'] as const;
const pick = <T extends string>(env: string | undefined, all: readonly T[], fallback: T[]): T[] =>
  env ? all.filter((value) => env.split(',').includes(value)) : fallback;

const TEXT = {
  en: {
    switch: /Hands-free \(experimental\)/,
    turnOn: 'Turn on',
    tapToSpeak: 'Tap to speak',
    undo: 'Undo',
  },
  'pt-BR': {
    switch: /Mãos livres \(experimental\)/,
    turnOn: 'Ligar',
    tapToSpeak: 'Tocar para falar',
    undo: 'Desfazer',
  },
} as const;

const OPT_IN_KEY = 'lotties.voice-test.opt-in';

async function shot(page: Page, name: string, full = false) {
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  await page.screenshot({
    path: path.join(SHOTS, `hands-free-${name}.png`),
    fullPage: full,
  });
}

async function speak(page: Page, tapToSpeak: string) {
  const before = await page.getByTestId('hands-free-outcome').count();
  await page.getByRole('button', { name: tapToSpeak }).click();
  await expect(page.getByTestId('hands-free-outcome')).toHaveCount(Math.min(before + 1, 5));
  await page.getByRole('button', { name: tapToSpeak }).waitFor();
}

test('hands-free at 360 px', async ({ browser }) => {
  for (const locale of pick(process.env.HANDS_FREE_LOCALES, LOCALES, ['pt-BR'])) {
    for (const scheme of pick(process.env.HANDS_FREE_SCHEMES, SCHEMES, ['light'])) {
      const t = TEXT[locale];
      const tag = `${locale}-${scheme}`;
      const context = await browser.newContext({
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        locale: locale === 'en' ? 'en-GB' : 'pt-BR',
        timezoneId: 'America/Sao_Paulo',
      });
      await context.addInitScript((value) => {
        try {
          window.localStorage.setItem('baby-routine.locale', value);
        } catch {
          /* ignore */
        }
      }, locale);
      const page = await context.newPage();

      // Settings: off; an opt-in of the first version shows that it changed; the explainer; on.
      await page.goto(`/dev/voice-lab?state=settings&scheme=${scheme}`);
      await page.evaluate((key) => window.localStorage.removeItem(key), OPT_IN_KEY);
      await page.reload();
      await page.getByTestId('voice-test-setting').waitFor();
      await shot(page, `settings-off-${tag}`);
      await page.evaluate((key) => window.localStorage.setItem(key, 'on'), OPT_IN_KEY);
      await page.reload();
      await page.getByTestId('voice-test-setting').getByRole('alert').waitFor();
      await shot(page, `settings-changed-${tag}`);
      await page.getByRole('switch', { name: t.switch }).click();
      await page.getByRole('dialog').waitFor();
      await shot(page, `explainer-${tag}`);
      await page.getByRole('dialog').getByRole('button', { name: t.turnOn }).click();
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      await shot(page, `settings-on-${tag}`);

      // Speak: a bottle logged (with Undo), a medicine refused, a diaper, undo, and nothing left to undo.
      await page.goto(`/dev/voice-lab?state=speak&scheme=${scheme}`);
      await page.getByTestId('voice-lab').waitFor();
      await page.getByTestId('voice-lab-free').getByRole('radio', { name: 'Português' }).click();
      await shot(page, `speak-start-${tag}`);
      await speak(page, t.tapToSpeak);
      await page.getByRole('button', { name: t.undo }).waitFor();
      await shot(page, `logged-${tag}`);
      await speak(page, t.tapToSpeak);
      await shot(page, `refused-medicine-${tag}`);
      await speak(page, t.tapToSpeak);
      await speak(page, t.tapToSpeak);
      await shot(page, `undone-${tag}`);
      await speak(page, t.tapToSpeak);
      await shot(page, `nothing-to-undo-${tag}`, true);

      // Now with the button: the preview pretends to be the phone app; the switch is turned on once the
      // page has loaded (the signed-out preview clears the account's device state at start).
      const now = await context.newPage();
      await now.addInitScript(() => {
        // A fixed bridge: nothing in the preview may replace it with the web one.
        Object.defineProperty(window, 'Capacitor', {
          value: Object.freeze({
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {},
          }),
          writable: false,
          configurable: false,
        });
      });
      await now.goto(`/dev/now?state=awake&scheme=${scheme}`);
      await now.getByRole('heading', { level: 1 }).first().waitFor({ state: 'attached' });
      await now.waitForTimeout(1500);
      await now.evaluate((key) => {
        window.localStorage.setItem(key, 'logs');
        window.dispatchEvent(new StorageEvent('storage', { key }));
      }, OPT_IN_KEY);
      await now.getByTestId('hands-free-entry').waitFor();
      await now.waitForTimeout(600);
      await shot(now, `now-entry-${tag}`);
      await context.close();
    }
  }
});
