import AVFoundation
import Combine
import Foundation
import LottiesWakeSpikeCore

/// The guided test v2's files (docs/IPHONE-WAKE-TEST.md "Teste guiado v2"): `Application Support/LottiesWakeSpike/
/// guided-v2/` holds `test.json` and, per attempt, its JSON and its WAV clip (16 kHz mono, the person's voice only). The
/// app's own container (deleted with the app), never an App Group; every write is atomic with
/// `completeUntilFirstUserAuthentication` protection, so an attempt is saved while the phone is locked; the folder and
/// every file are excluded from backup. Nothing here sends anything: the clips leave the phone only through "Share the
/// audio" (a zip in the temporary folder, deleted when the share sheet closes, when the screen closes and at the next
/// launch). "Delete the audio and the test", and the start of a new test, delete the whole folder. One serial queue:
/// writes and deletes run in the order they were asked for.
final class GuidedV2Store {
    private let queue = DispatchQueue(label: "app.lotties.wake-spike.guided-v2", qos: .utility)
    private let manager = FileManager.default
    private let protection = FileProtectionType.completeUntilFirstUserAuthentication

    /// `Application Support/LottiesWakeSpike/guided-v2`.
    var folder: URL? {
        manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("LottiesWakeSpike", isDirectory: true)
            .appendingPathComponent("guided-v2", isDirectory: true)
    }

    /// An attempt's clip, by its file name (only a name the test makes).
    func clipURL(_ name: String) -> URL? {
        guard V2Files.isAttempt(name, wav: true) else { return nil }
        return folder?.appendingPathComponent(name, isDirectory: false)
    }

    func saveTest(_ test: V2Test) {
        queue.async { [weak self] in
            guard let self, let data = try? GuidedV2Codec.encode(test) else { return }
            try? self.write(data, name: V2Files.testFile)
        }
    }

    /// Writes the clip (when given; a failed write drops the attempt's clip and says so), then the attempt's JSON.
    /// `done` gets the record as saved, on the main thread.
    func saveAttempt(_ attempt: V2Attempt, clip: [Int16]?, done: @escaping (V2Attempt) -> Void) {
        queue.async { [weak self] in
            var record = attempt
            if let self {
                if let clip, let name = record.clip?.file {
                    do {
                        try self.write(WavFile.data(clip, sampleRate: WakeEngine.sampleRate), name: name)
                    } catch {
                        record.clip = nil
                        record.clipNote = "write_failed"
                    }
                }
                if let data = try? GuidedV2Codec.encode(record) {
                    try? self.write(data, name: V2Files.json(record.fileBase))
                }
            }
            let saved = record
            DispatchQueue.main.async { done(saved) }
        }
    }

    /// The attempt's JSON again (a review mark).
    func saveRecord(_ attempt: V2Attempt) {
        queue.async { [weak self] in
            guard let self, let data = try? GuidedV2Codec.encode(attempt) else { return }
            try? self.write(data, name: V2Files.json(attempt.fileBase))
        }
    }

    /// The saved test and its attempts in order, on the main thread (nothing when the folder cannot be read, for
    /// example before the first unlock after a restart).
    func load(_ done: @escaping (V2Test?, [V2Attempt]) -> Void) {
        queue.async { [weak self] in
            var test: V2Test?
            var attempts: [V2Attempt] = []
            if let self, let folder = self.folder {
                if let data = try? Data(contentsOf: folder.appendingPathComponent(V2Files.testFile)) {
                    test = GuidedV2Codec.decode(V2Test.self, from: data)
                }
                let names = (try? self.manager.contentsOfDirectory(atPath: folder.path)) ?? []
                for name in names where V2Files.isAttempt(name) {
                    guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)),
                          let attempt = GuidedV2Codec.decode(V2Attempt.self, from: data)
                    else { continue }
                    attempts.append(attempt)
                }
            }
            attempts.sort { $0.seq < $1.seq }
            let loadedTest = test
            let loaded = attempts
            DispatchQueue.main.async { done(loadedTest, loaded) }
        }
    }

    /// Deletes the whole test: every clip and record.
    func deleteAll() {
        queue.async { [weak self] in
            guard let self, let folder = self.folder else { return }
            try? self.manager.removeItem(at: folder)
        }
    }

    // MARK: - Share the audio

    static var shareRoot: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("LottiesWakeSpikeAudio", isDirectory: true)
    }

    static func deleteShareStaging() {
        try? FileManager.default.removeItem(at: shareRoot)
    }

    /// Copies the attempts' clips into a folder in the temporary directory and zips it (the system's zip of a folder,
    /// NSFileCoordinator `forUploading`); when zipping fails, the separate files. Empty when nothing could be copied.
    /// Main-thread callback.
    func prepareAudioShare(_ attempts: [V2Attempt], language: String, done: @escaping ([URL]) -> Void) {
        queue.async { [weak self] in
            let urls = self?.stageAudio(attempts, language: language) ?? []
            DispatchQueue.main.async { done(urls) }
        }
    }

    private func stageAudio(_ attempts: [V2Attempt], language: String) -> [URL] {
        guard let folder else { return [] }
        let root = Self.shareRoot
        try? manager.removeItem(at: root)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let tag = String(language.filter { $0.isASCII && ($0.isLetter || $0 == "-") })
        let name = "lotties-wake-audio-\(tag)-\(formatter.string(from: Date()))"
        let staging = root.appendingPathComponent(name, isDirectory: true)
        do {
            try manager.createDirectory(at: staging, withIntermediateDirectories: true)
        } catch {
            return []
        }
        var copied: [URL] = []
        for attempt in attempts {
            guard let file = attempt.clip?.file, V2Files.isAttempt(file, wav: true) else { continue }
            let target = staging.appendingPathComponent(file, isDirectory: false)
            if (try? manager.copyItem(at: folder.appendingPathComponent(file, isDirectory: false), to: target)) != nil {
                copied.append(target)
            }
        }
        guard !copied.isEmpty else { return [] }
        let zipTarget = root.appendingPathComponent(name + ".zip", isDirectory: false)
        var zipped = false
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: staging, options: [.forUploading], error: &coordinationError) {
            temporaryZip in
            // The system's zip exists only inside this block.
            zipped = (try? self.manager.copyItem(at: temporaryZip, to: zipTarget)) != nil
        }
        if coordinationError == nil, zipped { return [zipTarget] }
        return copied
    }

    // MARK: - Writing

    private func write(_ data: Data, name: String) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        try prepare(folder)
        let url = folder.appendingPathComponent(name, isDirectory: false)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        excludeFromBackup(url)
    }

    /// Creates `LottiesWakeSpike` (if the log has not yet) and `guided-v2`, protected and excluded from backup.
    private func prepare(_ folder: URL) throws {
        for url in [folder.deletingLastPathComponent(), folder] where !manager.fileExists(atPath: url.path) {
            try manager.createDirectory(
                at: url, withIntermediateDirectories: true, attributes: [.protectionKey: protection])
            excludeFromBackup(url)
        }
    }

    private func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }
}

/// Plays one clip in the review, through the playback category (listening must be stopped: the runner's review never
/// plays while it runs). Main thread.
final class ClipPlayer: NSObject, ObservableObject, AVAudioPlayerDelegate {
    /// The file name playing, if any.
    @Published private(set) var playing: String?
    private var audio: AVAudioPlayer?

    @discardableResult
    func play(_ url: URL, name: String) -> Bool {
        stop()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
            let player = try AVAudioPlayer(contentsOf: url)
            player.delegate = self
            player.prepareToPlay()
            guard player.play() else {
                deactivate()
                return false
            }
            audio = player
            playing = name
            return true
        } catch {
            deactivate()
            return false
        }
    }

    func stop() {
        guard let audio else { return }
        audio.stop()
        self.audio = nil
        playing = nil
        deactivate()
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        DispatchQueue.main.async { [weak self] in self?.ended(player) }
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        DispatchQueue.main.async { [weak self] in self?.ended(player) }
    }

    private func ended(_ player: AVAudioPlayer) {
        guard audio === player else { return }
        audio = nil
        playing = nil
        deactivate()
    }

    private func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
