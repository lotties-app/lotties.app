package app.lotties.app.wake

import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin

/**
 * The short tones of the wake word mode (docs/design/51-wake-word.md section 4.2): a soft one after "lótis" when the
 * person pauses, one after a write, a different one with a refusal. Synthesised here (no audio file in the app), mono
 * 16-bit PCM. Pitches, lengths and levels are placeholders: the sound design is the orchestrator's decision. Pure.
 */
enum class Tone { WAKE, SUCCESS, REFUSAL }

object Tones {
    const val SAMPLE_RATE = 22_050

    private class Note(val hz: Double, val ms: Int)

    private fun notes(tone: Tone): List<Note> =
        when (tone) {
            Tone.WAKE -> listOf(Note(880.0, 120))
            Tone.SUCCESS -> listOf(Note(660.0, 90), Note(990.0, 120))
            Tone.REFUSAL -> listOf(Note(440.0, 110), Note(330.0, 150))
        }

    private fun level(tone: Tone): Double = if (tone == Tone.WAKE) 0.12 else 0.2

    fun pcm(tone: Tone): ShortArray {
        val gapSamples = SAMPLE_RATE * 30 / 1000
        val parts = notes(tone)
        val total = parts.sumOf { SAMPLE_RATE * it.ms / 1000 } + gapSamples * (parts.size - 1)
        val out = ShortArray(total)
        var position = 0
        parts.forEachIndexed { index, note ->
            val length = SAMPLE_RATE * note.ms / 1000
            val fade = min(length / 4, SAMPLE_RATE * 10 / 1000)
            for (i in 0 until length) {
                val envelope = when {
                    i < fade -> i.toDouble() / fade
                    i >= length - fade -> (length - 1 - i).toDouble() / fade
                    else -> 1.0
                }
                val value = sin(2.0 * PI * note.hz * i / SAMPLE_RATE) * envelope * level(tone)
                out[position + i] = (value * Short.MAX_VALUE).toInt().toShort()
            }
            position += length + if (index < parts.size - 1) gapSamples else 0
        }
        return out
    }

    fun durationMs(tone: Tone): Long = pcm(tone).size * 1000L / SAMPLE_RATE
}
