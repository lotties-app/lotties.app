import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { ApiClientContext } from '../api/ApiClientContext';
import { canLog } from '../baby/permissions';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { readConfig } from '../config/appConfig';
import { readEndedSession } from '../auth/endedSession';
import { useConsent } from '../consent/ConsentContext';
import { currentConsentStatus } from '../consent/consentStatusStore';
import { useDatabase } from '../db/DatabaseContext';
import { wakeLanguageFor } from '../handsFree/wakeLanguage';
import { useLocale } from '../i18n/useLocale';
import { capacitorShell } from '../platform/nativeShell';
import { wakeWordPlatform } from '../platform/wakeWord';
import type { WakeWordPlatform } from '../platform/wakeWordTypes';
import { readVoiceTestOptIn, subscribeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { useUnits } from '../units/useUnits';
import { loadAppliedPhrases } from '../voice/phrases/phraseCache';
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
 * a drain that leaves commands not written shows a notice that opens the wake word settings. When the shell goes away
 * because the consent is no longer current, listening stops and the iOS snapshot becomes the blocked one; when the
 * session ended (a refused token), listening stops and the account's wake files stay for its next sign-in.
 */
export default function HandsFreeWakeHost() {
  const platform = useMemo(() => wakeWordPlatform(), []);
  if (!platform) return null;
  return <WakeHost platform={platform} />;
}

/** Hosts mounted per account database (a StrictMode remount is not a departure). */
const mountedHosts = new Map<string, number>();

/**
 * Why listening must stop now that the shell is gone (design 51 G1, M5): the consent is no longer current (the consent
 * gate replaced the shell), or the session ended (signed out, a refused token: the landing page shows). Anything else
 * (a page outside the shell) leaves the session as it is.
 */
function leaveReason(databaseName: string): 'consent_required' | 'signed_out' | null {
  const status = currentConsentStatus();
  if (status === 'required') return 'consent_required';
  const ended = readEndedSession();
  if (
    status === 'signed-out' ||
    (ended !== undefined && (ended === null || ended === databaseName))
  ) {
    return 'signed_out';
  }
  return null;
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
  const api = useContext(ApiClientContext);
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
  const recordOptional = useRef(consent.recordOptional);
  const apiRef = useRef(api);
  useLayoutEffect(() => {
    state.current = {
      baby: baby ? { id: baby.id, role: baby.role, userId: baby.userId } : null,
      consentOk: consent.status === 'accepted',
      units: system,
    };
    languageRef.current = appLanguage;
    recordOptional.current = consent.recordOptional;
    apiRef.current = api;
  });

  useEffect(() => {
    const controller = new WakeController({
      platform,
      db,
      app: () => state.current,
      modelOrigin: modelOrigin(),
      appLanguage: () => languageRef.current,
      recordConsent: (granted) => recordOptional.current('wake_word', granted),
      // The voice phrases (design 53 section 5.2): the account's cached copy, asked again at a session's start.
      phrases: (language, refresh) => loadAppliedPhrases(db, apiRef.current, language, { refresh }),
      shell: capacitorShell,
    });
    let gone = false;
    mountedHosts.set(db.name, (mountedHosts.get(db.name) ?? 0) + 1);
    controller
      .mount()
      .then(() => {
        if (!gone) registerWakeController(controller);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      mountedHosts.set(db.name, (mountedHosts.get(db.name) ?? 1) - 1);
      registerWakeController(null);
      void controller.dispose();
      // Why the shell went away is known only after this commit (the consent gate does not render the host again):
      // decided once the commit's layout effects ran, and only if no host of this account mounted again (StrictMode).
      setTimeout(() => {
        if ((mountedHosts.get(db.name) ?? 0) > 0) return;
        const reason = leaveReason(db.name);
        if (reason) void controller.leave(reason);
      }, 0);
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
