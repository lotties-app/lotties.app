package app.lotties.app.wake

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The ring buffer, the feed timeline, frame activity and the energy gate (docs/design/51-wake-word.md section 2.5). */
class AudioTest {
    private fun samples(range: IntRange) = ShortArray(range.count()) { (range.first + it).toShort() }

    @Test
    fun theRingKeepsTheLastSamplesAcrossTheWrap() {
        val ring = RingBuffer(10)
        ring.write(samples(0..5))
        ring.write(samples(6..13))
        assertEquals(14L, ring.written)
        assertEquals(4L, ring.oldest)
        assertArrayEquals(samples(4..13), ring.copyFrom(0))
        assertArrayEquals(samples(10..13), ring.copyFrom(10))
        assertEquals(0, ring.copyFrom(14).size)
        assertEquals(0, ring.copyFrom(99).size)
    }

    @Test
    fun aWriteLongerThanTheRingKeepsItsTail() {
        val ring = RingBuffer(4)
        ring.write(samples(0..9))
        assertArrayEquals(samples(6..9), ring.copyFrom(0))
        ring.write(samples(10..11), 1)
        assertArrayEquals(samples(7..10), ring.copyFrom(0))
        ring.clear()
        assertEquals(0L, ring.written)
        assertEquals(0, ring.copyFrom(0).size)
    }

    @Test
    fun theTimelineMapsTheRecognisersClockAcrossGaps() {
        val timeline = FeedTimeline()
        timeline.fed(absoluteStart = 1_000, count = 100)
        timeline.fed(absoluteStart = 1_100, count = 100) // contiguous: same segment
        timeline.fed(absoluteStart = 5_000, count = 50) // the gate was closed in between
        assertEquals(250L, timeline.fed)
        assertEquals(1_000L, timeline.absoluteAt(0))
        assertEquals(1_150L, timeline.absoluteAt(150))
        assertEquals(5_010L, timeline.absoluteAt(210))
        assertEquals(5_049L, timeline.absoluteAt(10_000)) // past the end: the last fed sample
        assertNull(FeedTimeline().absoluteAt(0))
    }

    @Test
    fun frameActivityCountsLoudFramesAfterAPoint() {
        val activity = FrameActivity(capacityFrames = 5)
        listOf(false, true, true, false, true, false, false).forEachIndexed { i, loud -> activity.record(i * 320L, loud) }
        // Holds frames 2..6 (capacity 5): loud at 2 and 4.
        assertEquals(40L, activity.activeMsSince(0, 20))
        assertEquals(20L, activity.activeMsSince(3 * 320L, 20))
        assertEquals(40L, activity.trailingQuietMs(20))
    }

    private fun tone(db: Double): ShortArray {
        val amplitude = Math.pow(10.0, db / 20.0) * 32767 * Math.sqrt(2.0)
        return ShortArray(320) { (amplitude * Math.sin(2 * Math.PI * 440 * it / 16_000)).toInt().toShort() }
    }

    @Test
    fun levelsAreRmsInDbfs() {
        assertEquals(EnergyGate.SILENCE_DB, EnergyGate.levelDb(ShortArray(320)), 0.0)
        assertEquals(-20.0, EnergyGate.levelDb(tone(-20.0)), 0.5)
        assertEquals(EnergyGate.SILENCE_DB, EnergyGate.levelDb(ShortArray(0)), 0.0)
    }

    @Test
    fun theGateOpensAfterLoudFramesAndClosesAfterQuiet() {
        val gate = EnergyGate(frameMs = 20, openAboveDb = 6.0, openForMs = 150, windowMs = 1_000)
        var start = 0L
        fun feed(db: Double, frames: Int): List<EnergyGate.Change> =
            (1..frames).map { gate.process(db, start).also { start += 320 } }
        // A quiet room settles the floor.
        assertTrue(feed(-70.0, 100).none { it != EnergyGate.Change.NONE })
        assertFalse(gate.isOpen)
        // 7 loud frames (140 ms) do not open it, the 8th (160 ms) does, from the first loud frame.
        val loudStart = start
        val opening = feed(-30.0, 8)
        assertEquals(EnergyGate.Change.OPENED, opening.last())
        assertTrue(opening.dropLast(1).all { it == EnergyGate.Change.NONE })
        assertEquals(loudStart, gate.openedAt)
        // 800 ms of quiet close it.
        val closing = feed(-70.0, 40)
        assertEquals(EnergyGate.Change.CLOSED, closing.last())
        assertFalse(gate.isOpen)
    }

    @Test
    fun theOpenShareRaisesTheThresholdInANoisyRoom() {
        val gate = EnergyGate(frameMs = 20, openAboveDb = 6.0, openForMs = 20, windowMs = 1_000)
        var start = 0L
        repeat(50) { gate.process(-80.0, start); start += 320 }
        assertEquals(0.0, gate.openShare(), 1e-9)
        // TV-like level changes keep it open most of the window.
        repeat(50) { i -> gate.process(if (i % 2 == 0) -30.0 else -40.0, start); start += 320 }
        assertTrue(gate.openShare() > 0.8)
    }
}
