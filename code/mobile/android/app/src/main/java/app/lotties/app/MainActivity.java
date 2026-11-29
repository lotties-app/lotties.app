package app.lotties.app;

import android.os.Bundle;
import app.lotties.app.shared.LottiesSharedPlugin;
import app.lotties.app.speech.LottiesSpeechPlugin;
import app.lotties.app.voice.LottiesVoicePlugin;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // App-local plugins are registered before the bridge starts (super.onCreate).
        registerPlugin(LottiesSharedPlugin.class);
        registerPlugin(LottiesVoicePlugin.class);
        // The experimental voice test's recogniser (docs/design/49a-voice-lab.md).
        registerPlugin(LottiesSpeechPlugin.class);
        // The wake word service's plugin, only in a build with LOTTIES_WAKE_WORD=true (app/build.gradle), and only with
        // the bridge's logging off (WakeWordPlugins.quietConfig); nothing changes in other builds.
        CapConfig quiet = WakeWordPlugins.quietConfig(this);
        if (quiet != null) config = quiet;
        registerPlugins(WakeWordPlugins.all(quiet != null));
        super.onCreate(savedInstanceState);
    }
}
