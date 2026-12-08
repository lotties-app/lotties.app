/*
 * The name of the wake core build (docs/design/51-wake-word.md 17.3.3 `version().bundle`): both the core bundle
 * (vite.wake-core.config.ts) and the app (vite.config.ts) define `__LOTTIES_WAKE_CORE_BUNDLE__` with the same function
 * (build-info.ts `wakeCoreBundleId`), so a page and the core of one build name the same bundle. The page writes it into
 * the snapshot with its voice phrases, and the core uses them only when it is its own (design 53 section 5.3: the page
 * checked them with this parser). Vitest runs with the app's define, so the tests and the bundle they build agree.
 * Without any define: "source".
 */

declare const __LOTTIES_WAKE_CORE_BUNDLE__: string | undefined;

export function coreBundleId(): string {
  return typeof __LOTTIES_WAKE_CORE_BUNDLE__ === 'string' ? __LOTTIES_WAKE_CORE_BUNDLE__ : 'source';
}
