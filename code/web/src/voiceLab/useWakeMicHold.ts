import { useEffect, useState } from 'react';

/** A running wake word session holds the microphone (wakeWord/wakeActivity.ts), with the word that wakes it. */
export interface WakeMicHold {
  active: boolean;
  word: string | null;
}

const FREE: WakeMicHold = { active: false, word: null };

/**
 * Whether a wake word session runs on this phone (docs/design/51-wake-word.md section 8, T4): then the tap-to-Speak
 * button stays off and says to use the wake word, so the two never fight for the microphone. Only a build with
 * VITE_WAKE_WORD loads the wake chunk (lazy, behind the inline comparison); every other build always reads "free".
 */
export function useWakeMicHold(): WakeMicHold {
  const [hold, setHold] = useState<WakeMicHold>(FREE);
  useEffect(() => {
    if (import.meta.env.VITE_WAKE_WORD !== 'true') return;
    let gone = false;
    let unsubscribe: (() => void) | undefined;
    void import('../wakeWord/wakeActivity').then((activity) => {
      if (gone) return;
      const read = () => {
        const now = activity.readWakeActivity();
        setHold({ active: now.active, word: now.word });
      };
      read();
      unsubscribe = activity.subscribeWakeActivity(read);
    });
    return () => {
      gone = true;
      unsubscribe?.();
    };
  }, []);
  return hold;
}
