package app.lotties.app.wake;

import com.sun.jna.Native;
import com.sun.jna.Pointer;
import java.nio.charset.StandardCharsets;
import org.vosk.Model;

/**
 * The vocabulary check of the C API, {@code int vosk_model_find_word(VoskModel *model, const char *word)} (vosk_api.h:
 * the word's symbol, or -1), which the Java binding of vosk-android 0.3.75 does not expose. JNA direct mapping on the
 * same library as org.vosk.LibVosk ("vosk"). The word is passed as NUL-terminated UTF-8 bytes, the encoding of the
 * model's symbol table. If the symbol were missing from the library, the class fails to load and the caller treats
 * every word as unchecked: the service then refuses to listen (fail closed).
 */
final class VoskWords {
    static {
        Native.register(VoskWords.class, "vosk");
    }

    private VoskWords() {}

    private static native int vosk_model_find_word(Pointer model, byte[] word);

    static int find(Model model, String word) {
        byte[] utf8 = word.getBytes(StandardCharsets.UTF_8);
        byte[] terminated = new byte[utf8.length + 1];
        System.arraycopy(utf8, 0, terminated, 0, utf8.length);
        return vosk_model_find_word(model.getPointer(), terminated);
    }
}
