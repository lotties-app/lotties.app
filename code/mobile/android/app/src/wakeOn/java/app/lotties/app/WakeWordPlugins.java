package app.lotties.app;

import app.lotties.app.wake.LottiesWakePlugin;
import com.getcapacitor.Plugin;
import java.util.Collections;
import java.util.List;

/**
 * A build with the wake word service (LOTTIES_WAKE_WORD=true; app/build.gradle, docs/design/51-wake-word.md): the
 * LottiesWake plugin, the only way to start the service. The other copy of this class is src/wakeOff/java.
 */
final class WakeWordPlugins {
    private WakeWordPlugins() {}

    static List<Class<? extends Plugin>> all() {
        return Collections.<Class<? extends Plugin>>singletonList(LottiesWakePlugin.class);
    }
}
