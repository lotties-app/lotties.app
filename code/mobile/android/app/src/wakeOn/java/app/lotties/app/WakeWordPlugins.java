package app.lotties.app;

import android.content.Context;
import app.lotties.app.wake.LottiesWakePlugin;
import com.getcapacitor.CapConfig;
import com.getcapacitor.Plugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import org.json.JSONObject;

/**
 * A build with the wake word service (LOTTIES_WAKE_WORD=true; app/build.gradle, docs/design/51-wake-word.md): the
 * LottiesWake plugin, the only way to start the service, and a Capacitor configuration with the bridge's logging off.
 * In a debuggable build Capacitor 8.5.3's bridge logs every plugin result and event payload (native-bridge
 * `logFromNative` writes `JSON.stringify(result.data)` to the console, which BridgeWebChromeClient forwards to
 * logcat), which would put utterance texts and spoken answers in the log; with `android.loggingBehavior: none` it logs
 * nothing. If that configuration cannot be made, the plugin is not registered (fail closed). The other copy of this
 * class is src/wakeOff/java.
 */
final class WakeWordPlugins {
    private WakeWordPlugins() {}

    /** The app's own capacitor.config.json with `android.loggingBehavior` = `none`, or null when it cannot be made. */
    static CapConfig quietConfig(Context context) {
        try {
            JSONObject config = new JSONObject(readAsset(context, "capacitor.config.json"));
            JSONObject android = config.optJSONObject("android");
            if (android == null) {
                android = new JSONObject();
                config.put("android", android);
            }
            android.put("loggingBehavior", "none");
            // The public app configuration (no user data), where CapConfig.loadFromFile can read it.
            File folder = new File(context.getNoBackupFilesDir(), "wake-capacitor");
            if (!folder.isDirectory() && !folder.mkdirs()) return null;
            try (FileOutputStream out = new FileOutputStream(new File(folder, "capacitor.config.json"))) {
                out.write(config.toString().getBytes(StandardCharsets.UTF_8));
            }
            CapConfig quiet = CapConfig.loadFromFile(context, folder.getAbsolutePath());
            return quiet.isLoggingEnabled() ? null : quiet;
        } catch (Exception error) {
            return null;
        }
    }

    static List<Class<? extends Plugin>> all(boolean quiet) {
        if (!quiet) return Collections.emptyList();
        return Collections.<Class<? extends Plugin>>singletonList(LottiesWakePlugin.class);
    }

    private static String readAsset(Context context, String name) throws Exception {
        try (InputStream in = context.getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }
}
