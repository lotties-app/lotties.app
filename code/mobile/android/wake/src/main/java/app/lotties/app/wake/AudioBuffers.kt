package app.lotties.app.wake

/*
 * The audio the service keeps, all in memory, never written, logged or sent (docs/design/51-wake-word.md section 2.5).
 * Pure: no Android API, JVM unit tests. Samples are 16-bit mono at 16 kHz; positions are absolute sample indexes counted
 * from the start of the capture.
 */

/** The last `capacity` samples of the microphone: stage 2 starts from the end of the wake word, which is in the past. */
class RingBuffer(val capacity: Int) {
    init {
        require(capacity > 0) { "capacity must be positive" }
    }

    private val data = ShortArray(capacity)

    /** Absolute index of the next sample (the number of samples written so far). */
    var written: Long = 0
        private set

    /** The oldest absolute index still held. */
    val oldest: Long get() = maxOf(0L, written - capacity)

    fun write(samples: ShortArray, count: Int = samples.size) {
        require(count in 0..samples.size) { "count out of range" }
        // Only the last `capacity` samples of a long write can survive.
        val skip = maxOf(0, count - capacity)
        var position = ((written + skip) % capacity).toInt()
        var index = skip
        while (index < count) {
            val run = minOf(count - index, capacity - position)
            System.arraycopy(samples, index, data, position, run)
            index += run
            position = (position + run) % capacity
        }
        written += count
    }

    /** The samples from absolute index `from` (clamped to what is held) up to now; empty when `from` is not in the past. */
    fun copyFrom(from: Long): ShortArray {
        val start = maxOf(from, oldest)
        if (start >= written) return ShortArray(0)
        val length = (written - start).toInt()
        val out = ShortArray(length)
        var position = (start % capacity).toInt()
        var index = 0
        while (index < length) {
            val run = minOf(length - index, capacity - position)
            System.arraycopy(data, position, out, index, run)
            index += run
            position = (position + run) % capacity
        }
        return out
    }

    /** Forgets everything (stop, pause): zeroes the memory. */
    fun clear() {
        data.fill(0)
        written = 0
    }
}

/**
 * Which absolute samples a recogniser was fed. The spotter is fed only while the energy gate is open, so its own clock
 * (Vosk word times: seconds of audio it was fed) has gaps against the capture's; this maps one to the other.
 */
class FeedTimeline(private val maxSegments: Int = 64) {
    private class Segment(val fedStart: Long, val absoluteStart: Long, var length: Long)

    private val segments = ArrayDeque<Segment>()

    /** Samples fed so far (the recogniser's clock in samples). */
    var fed: Long = 0
        private set

    /** Records that `count` samples starting at absolute index `absoluteStart` were fed. */
    fun fed(absoluteStart: Long, count: Int) {
        if (count <= 0) return
        val last = segments.lastOrNull()
        if (last != null && last.absoluteStart + last.length == absoluteStart) {
            last.length += count
        } else {
            segments.addLast(Segment(fed, absoluteStart, count.toLong()))
            while (segments.size > maxSegments) segments.removeFirst()
        }
        fed += count
    }

    /** The absolute index of the recogniser's sample `fedSample` (clamped into its segment), or null when forgotten. */
    fun absoluteAt(fedSample: Long): Long? {
        val target = fedSample.coerceIn(0L, maxOf(0L, fed - 1))
        val segment = segments.lastOrNull { it.fedStart <= target } ?: return null
        val offset = (target - segment.fedStart).coerceAtMost(segment.length)
        return segment.absoluteStart + offset
    }

    fun clear() {
        segments.clear()
        fed = 0
    }
}

/**
 * Whether each recent frame was loud (above the noise floor by the gate's margin), so that "did the command start
 * within 1 s after the wake word?" can be answered for frames that are already in the past when the wake is seen.
 */
class FrameActivity(private val capacityFrames: Int) {
    private val starts = LongArray(capacityFrames)
    private val active = BooleanArray(capacityFrames)
    private var count = 0L

    fun record(frameStart: Long, isActive: Boolean) {
        val slot = (count % capacityFrames).toInt()
        starts[slot] = frameStart
        active[slot] = isActive
        count++
    }

    /** Loud milliseconds among the recorded frames that start at or after `from` (absolute sample index). */
    fun activeMsSince(from: Long, frameMs: Int): Long {
        val held = minOf(count, capacityFrames.toLong()).toInt()
        var loud = 0
        for (i in 0 until held) {
            if (active[i] && starts[i] >= from) loud++
        }
        return loud.toLong() * frameMs
    }

    /** The longest run of quiet milliseconds at the end of the recorded frames (end of speech). */
    fun trailingQuietMs(frameMs: Int): Long {
        val held = minOf(count, capacityFrames.toLong()).toInt()
        var quiet = 0
        for (k in 1..held) {
            val slot = ((count - k) % capacityFrames).toInt()
            if (active[slot]) break
            quiet++
        }
        return quiet.toLong() * frameMs
    }

    fun clear() {
        count = 0
    }
}
