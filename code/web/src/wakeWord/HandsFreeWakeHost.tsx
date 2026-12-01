import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { canLog } from '../baby/permissions';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { readConfig } from '../config/appConfig';
import { useConsent } from '../consent/ConsentContext';
import { useDatabase } from '../db/DatabaseContext';
import { wakeLanguageFor } from '../handsFree/wakeLanguage';
import { useLocale } from '../i18n/useLocale';
import { capacitorShell } from '../platform/nativeShell';
import { wakeWordPlatform } from '../platform/wakeWord';
import type { WakeWordPlatform } from '../platform/wakeWordTypes';
import { readVoiceTestOptIn, subscribeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { useUnits } from '../units/useUnits';
import { LockedResultsNotice } from './LockedResultsList';
import { useWakeController } from './useWakeController';
import { WakeController, registerWakeController } from './wakeController';
import type { WakeAppState } from './wakeHost';
import { WakeStatusLine } from './WakeStatusLine';

/**
 * The wake word host in the app shell (docs/design/51-wake-word.md sections 3.4 and 3.6): mounted on every screen of
 * the shell while signed in, only inside the Android app of a build with VITE_WAKE_WORD (AppShell loads this chunk
 * behind the inline comparison) and only when the plugin reports the service. It makes the account's WakeController
 * (which subscribes, reads the status, stops another account's session, reads the last stop), keeps it fed with the
 * selected baby, the consent and the units, stops the session when the consent is lost, the selected baby's role
 * cannot log, hands-free is switched off or the app's language changes the session language, and shows the state.
 * Inside the iOS app (design 51 section 17) the controller also drains native's queue and keeps the snapshot current;
 * a drain that leaves commands not written shows a notice that opens the wake word settings.
 */
export default function HandsFreeWakeHost() {
  const platform = useMemo(() => wakeWordPlatform(), []);
  if (!platform) return null;
  return <WakeHost platform={platform} />;
}

/** The Lotties web origin the model is downloaded from (the API's origin in the apps, https). */
function modelOrigin(): string {
  const config = readConfig();
  const base = config.ok ? config.config.apiBaseUrl : '';
  try {
    return base ? new URL(base).origin : window.location.origin;
  } catch {
    return window.location.origin;
  }
}

function WakeHost({ platform }: { platform: WakeWordPlatform }) {
  const db = useDatabase();
  const { baby } = useSelectedBaby();
  const consent = useConsent();
  const { locale } = useLocale();
  const { system } = useUnits();
  const handsFreeOn = useSyncExternalStore(
    subscribeVoiceTestOptIn,
    readVoiceTestOptIn,
    () => false,
  );
  const appLanguage = wakeLanguageFor(locale);

  // What an utterance reads at the moment it arrives (refs, not props: the host lives across renders).
  const state = useRef<WakeAppState>({ baby: null, consentOk: false, units: system });
  const languageRef = useRef(appLanguage);
  const consentRequired = useRef(false);
  const recordOptional = useRef(consent.recordOptional);
  useLayoutEffect(() => {
    state.current = {
      baby: baby ? { id: baby.id, role: baby.role, userId: baby.userId } : null,
      consentOk: consent.status === 'accepted',
      units: system,
    };
    languageRef.current = appLanguage;
    consentRequired.current = consent.status === 'required';
    recordOptional.current = consent.recordOptional;
  });

  useEffect(() => {
    const controller = new WakeController({
      platform,
      db,
      app: () => state.current,
      modelOrigin: modelOrigin(),
      appLanguage: () => languageRef.current,
      recordConsent: (granted) => recordOptional.current('wake_word', granted),
      shell: capacitorShell,
    });
    let gone = false;
    controller
      .mount()
      .then(() => {
        if (!gone) registerWakeController(controller);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      registerWakeController(null);
      // Leaving the shell because the consent is no longer current stops listening (design 38).
      if (consentRequired.current && controller.running()) void controller.stop('consent_required');
      void controller.dispose();
    };
  }, [platform, db]);

  const { controller, view, settings } = useWakeController();
  const running = controller !== null && view !== null && controller.running();
  const sessionLanguage = view?.status?.language ?? null;

  useEffect(() => {
    // iOS: the snapshot follows the selected baby, its role, the consent and the units (debounced).
    controller?.appChanged();
  }, [controller, baby?.id, baby?.role, consent.status, system]);

  useEffect(() => {
    if (!controller || !running) return;
    if (consent.status === 'required') void controller.stop('consent_required');
    else if (baby && !canLog(baby)) void controller.stop('role_cannot_log');
  }, [controller, running, consent.status, baby]);

  useEffect(() => {
    if (!controller || !settings) return;
    // Hands-free switched off (Settings > Experimental): the wake mode goes with it.
    if (!handsFreeOn && settings.optedIn) void controller.optOut();
    else if (running && !settings.optedIn) void controller.stop('opted_out');
  }, [controller, settings, handsFreeOn, running]);

  useEffect(() => {
    if (!controller || !running || settings?.language !== 'app') return;
    // One language per session: the app's language changed, so the session stops; she starts it again in the new one.
    if (sessionLanguage !== null && appLanguage !== sessionLanguage) void controller.stop('user');
  }, [controller, running, settings?.language, appLanguage, sessionLanguage]);

  if (!controller || !view?.available) return null;
  return (
    <>
      <WakeStatusLine controller={controller} view={view} />
      <LockedResultsNotice controller={controller} count={view.lockedNotice} />
    </>
  );
}
