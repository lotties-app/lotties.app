import { CORE_VERSION, type LottiesWakeCoreGlobal } from './coreContract';
import { call } from './wakeCore';

/*
 * The entry of the JavaScriptCore bundle (docs/design/51-wake-word.md section 17, D3): `build:wake-core` builds this
 * file alone (vite.wake-core.config.ts) into dist-wake-core/lotties-wake-core.js, which native evaluates once per
 * session and then calls through `LottiesWakeCore.call(name, inputJson)`.
 */

const core: LottiesWakeCoreGlobal = { version: CORE_VERSION, call };

(globalThis as { LottiesWakeCore?: LottiesWakeCoreGlobal }).LottiesWakeCore = core;
