# The wake word service (docs/design/51-wake-word.md). Only used if the app ever turns minification on (it is off today).
# JNA reaches Vosk's native library through reflection and direct mapping: keep JNA, Vosk and the direct-mapped class.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class org.vosk.** { *; }
-keep class app.lotties.app.wake.VoskWords { *; }
-dontwarn java.awt.**
