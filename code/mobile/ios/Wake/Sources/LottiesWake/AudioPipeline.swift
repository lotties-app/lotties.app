import AVFoundation
import LottiesWakeCore

/// The audio of a wake session (docs/design/51-wake-word.md 3.2, D7, D8), as the prototype runs it
/// (WakeSpikeController): `AVAudioSession` `.playAndRecord`, mode default (`.measurement` in a build prepared with
/// WAKE_AUDIO_MODE=measurement, a test option), `.mixWithOthers` + `.defaultToSpeaker`,
/// activated from a tap in the foreground; one `AVAudioEngine` whose input tap is converted to 16 kHz mono 16-bit
/// (`onSamples`, on the tap's thread), and one `AVAudioPlayerNode` on the same engine for everything the phone says
/// (sentences rendered by `AVSpeechSynthesizer.write`, the tones and the "answer now" cue), so playback goes on with the
/// screen locked (P0: 7 of 7 sentences played, 4 locked) and the microphone never stops for it. Audio is never kept.
/// Main thread, except `onSamples`.
final class AudioPipeline {
    static let sampleRate = 16_000

    enum Failure: Error {
        case noInput, noConverter, noFormat
    }

    /// Where the 16 kHz mono samples go (called on the tap's thread). Set on the main thread before an engine starts:
    /// each engine's tap keeps the sink it started with, so the tap thread never reads this property.
    var onSamples: (([Int16]) -> Void)?

    private(set) var engine: AVAudioEngine?
    private(set) var player: AVAudioPlayerNode?
    /// The player's format: mono, Float32, at the output's rate (what speech and tones are converted to).
    private(set) var playerFormat: AVAudioFormat?
    /// Counts engines started: buffers scheduled on one generation's player are gone with it.
    private(set) var generation = 0

    var isRunning: Bool { engine?.isRunning == true }

    /// The audio session's mode of this build (N1): `default` unless the wake variant was prepared with
    /// WAKE_AUDIO_MODE=measurement (scripts/prepare_wake_variant.py writes the Info.plist key).
    static let audioMode = AudioModeOption.read(Bundle.main.object(forInfoDictionaryKey: AudioModeOption.infoKey))

    /// The category and activation (a start from a tap, or a resume).
    func activateSession() throws {
        let session = AVAudioSession.sharedInstance()
        let mode: AVAudioSession.Mode = Self.audioMode == .measurement ? .measurement : .default
        try session.setCategory(.playAndRecord, mode: mode, options: [.mixWithOthers, .defaultToSpeaker])
        try session.setActive(true)
    }

    /// Builds and starts a new engine (any old one is stopped first).
    func startEngine() throws {
        stopEngine()
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let hardware = input.outputFormat(forBus: 0)
        guard hardware.sampleRate > 0, hardware.channelCount > 0 else { throw Failure.noInput }
        guard let target = AVAudioFormat(
                commonFormat: .pcmFormatInt16, sampleRate: Double(Self.sampleRate), channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: hardware, to: target)
        else { throw Failure.noConverter }
        let ratio = target.sampleRate / hardware.sampleRate
        // A local reference, as the prototype does: the tap thread and the main thread share no mutable state.
        let deliver = onSamples
        input.installTap(onBus: 0, bufferSize: 4096, format: hardware) { buffer, _ in
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
            guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            let status = converter.convert(to: converted, error: &error) { _, inputStatus in
                if supplied {
                    inputStatus.pointee = .noDataNow
                    return nil
                }
                supplied = true
                inputStatus.pointee = .haveData
                return buffer
            }
            guard status != .error, converted.frameLength > 0, let channel = converted.int16ChannelData else { return }
            let samples = Array(UnsafeBufferPointer(start: channel[0], count: Int(converted.frameLength)))
            deliver?(samples)
        }
        let output = engine.outputNode.outputFormat(forBus: 0).sampleRate
        guard let format = AVAudioFormat(standardFormatWithSampleRate: output > 0 ? output : 44_100, channels: 1) else {
            input.removeTap(onBus: 0)
            throw Failure.noFormat
        }
        let player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw error
        }
        player.play()
        generation += 1
        self.engine = engine
        self.player = player
        playerFormat = format
    }

    func stopEngine() {
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        engine = nil
        player = nil
        playerFormat = nil
    }

    /// Stops the engine and, for a pause or a stop, releases the audio session (other apps' audio comes back).
    func stop(deactivate: Bool) {
        stopEngine()
        if deactivate {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// A tone as a buffer in the player's format.
    func toneBuffer(_ tone: Tone) -> AVAudioPCMBuffer? {
        guard let format = playerFormat else { return nil }
        let samples = Tones.samples(tone, sampleRate: format.sampleRate)
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
              let channel = buffer.floatChannelData?[0]
        else { return nil }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        for (index, sample) in samples.enumerated() { channel[index] = sample }
        return buffer
    }

    /// Schedules `buffers` in order on the player; `done` runs once on the main thread with how many were reported
    /// played back (`.dataPlayedBack`) before every one came back or `deadline` passed. Nothing scheduled: done(0) at
    /// once. The engine must run: `play()` on a stopped engine raises an exception, so it is checked right before.
    func play(_ buffers: [AVAudioPCMBuffer], deadlineMs: Int, done: @escaping (_ playedBack: Int) -> Void) {
        guard !buffers.isEmpty, let player, let engine, engine.isRunning else {
            DispatchQueue.main.async { done(0) }
            return
        }
        // Counted on the main thread only; a class, so the Sendable callbacks never mutate a captured var.
        let state = PlayState()
        let generation = self.generation
        let total = buffers.count
        let finish: () -> Void = {
            guard !state.finished else { return }
            state.finished = true
            done(state.played)
        }
        for buffer in buffers {
            player.scheduleBuffer(
                buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack,
                completionHandler: { [weak self] _ in
                    // On an audio thread.
                    DispatchQueue.main.async {
                        guard self?.generation == generation else { return finish() }
                        state.played += 1
                        if state.played >= total { finish() }
                    }
                })
        }
        guard player.engine?.isRunning == true else {
            DispatchQueue.main.async { finish() }
            return
        }
        if !player.isPlaying { player.play() }
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(max(0, deadlineMs))) { finish() }
    }

    /// The progress of one `play`, touched on the main thread only.
    private final class PlayState {
        var played = 0
        var finished = false
    }

    /// Drops whatever is still scheduled on the player (a cut sentence); the node stays ready.
    func flushPlayer() {
        guard let player, player.engine?.isRunning == true else { return }
        player.stop()
        player.play()
    }

    /// Whether the output is wireless (the longer echo and cue guards). The port type only, never its name.
    static var wirelessOutput: Bool {
        let wireless: Set<AVAudioSession.Port> = [.bluetoothA2DP, .bluetoothLE, .bluetoothHFP, .airPlay, .carAudio]
        return AVAudioSession.sharedInstance().currentRoute.outputs.contains { wireless.contains($0.portType) }
    }

    /// The microphone permission as the page names it.
    static var microphonePermission: String {
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        default: return "prompt"
        }
    }

    static func requestMicrophone(_ done: @escaping (Bool) -> Void) {
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted: done(true)
        case .denied: done(false)
        default: session.requestRecordPermission { granted in DispatchQueue.main.async { done(granted) } }
        }
    }
}
