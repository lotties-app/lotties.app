package app.lotties.app;

import android.content.Context;
import com.getcapacitor.CapConfig;
import com.getcapacitor.Plugin;
import java.util.Collections;
import java.util.List;

/**
 * A build without the wake word service (LOTTIES_WAKE_WORD is not true, the default; app/build.gradle): no plugin, no
 * :wake module, no microphone foreground service in the manifest, and Capacitor's own configuration unchanged. The web
 * contract (platform/wakeWord.ts) answers `available: false`. The other copy of this class is src/wakeOn/java.
 */
final class WakeWordPlugins {
    private WakeWordPlugins() {}

    static CapConfig quietConfig(Context context) {
        return null;
    }

    static List<Class<? extends Plugin>> all(boolean quiet) {
        return Collections.emptyList();
    }
}
