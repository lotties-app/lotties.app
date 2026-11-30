package app.lotties.app.wake

import org.vosk.LibVosk
import org.vosk.LogLevel
import org.vosk.Model
import org.vosk.Recognizer
import java.io.Closeable
import java.io.File

/**
 * The installed Vosk model (vosk-model-small-pt-0.3) and the recognisers made from it: the stage 1 spotter, the stage 3
 * yes/no listener and, when stage 2 runs on Vosk, the command recogniser, each with its grammar (docs/design/51-wake-word.md
 * section 2.2). Every grammar word is checked against the model's vocabulary first; a word Vosk does not know would be
 * dropped silently, so the caller refuses to listen on any miss. Recognisers are used on the audio thread only.
 */
class VoskEngine private constructor(private val model: Model) : Closeable {
    /** The grammar words the model does not know (or could not be checked): non-empty means do not listen. */
    fun missingWords(words: List<String>): List<String> {
        // Loads the direct mapping once; a missing native symbol throws here (UnsatisfiedLinkError): nothing checkable.
        val checkable =
            try {
                VoskWords.find(model, UNK)
                true
            } catch (error: Throwable) {
                false
            }
        if (!checkable) return words.distinct()
        return WordCheck.missing(words) { word -> VoskWords.find(model, word) }
    }

    /** A recogniser on `grammar` (phrases, plus `[unk]`); words with times and confidences when `words`. */
    fun recognizer(grammar: List<String>, sampleRate: Int, words: Boolean, alternatives: Int = 0): Recognizer {
        val recognizer = Recognizer(model, sampleRate.toFloat(), WordCheck.grammarJson(grammar))
        if (alternatives > 0) {
            recognizer.setMaxAlternatives(alternatives)
        } else {
            recognizer.setWords(words)
            recognizer.setPartialWords(words)
        }
        return recognizer
    }

    override fun close() {
        model.close()
    }

    companion object {
        /** Loads the model folder; throws ModelException(LOAD) when Vosk cannot. */
        fun load(folder: File): VoskEngine {
            try {
                // Kaldi's own messages: warnings and errors only (no information lines, never what was heard).
                LibVosk.setLogLevel(LogLevel.WARNINGS)
                return VoskEngine(Model(folder.absolutePath))
            } catch (error: Throwable) {
                // The cause tells the caller whether the files may be damaged (an IOException from Vosk) or the phone
                // was short of memory (OutOfMemoryError): only the first may lead to deleting the model.
                throw ModelException(ModelProblem.LOAD, "the model could not be loaded", error)
            }
        }
    }
}
