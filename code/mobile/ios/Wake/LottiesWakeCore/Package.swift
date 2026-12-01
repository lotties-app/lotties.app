// swift-tools-version: 5.9
import PackageDescription

// The pure, Foundation-only part of T10, hands-free logging on a locked iPhone (docs/design/51-wake-word.md section 17,
// package P2): the session's state machine (WakeMachine), the echo guard, the "answer now" cue and the yes/no window
// (ConfirmSequence), the self-wake check, the bare re-wake rule (ReWake), the wake matcher, debounce and ring buffer
// (copied from the prototype, code/mobile/ios/WakeSpike/LottiesWakeSpikeCore), the queue file with its lock and the ids
// in flight (QueueStore), the last-state file, the session rules, the status JSON (WakeWire), the core's inputs and
// answers (CoreCalls) and the tones. No UIKit, no audio, no Vosk, no JavaScriptCore, so `swift test` runs it on a Linux
// runner (.github/workflows/ios-wake.yml, job `core`). Only the wake package (../Package.swift) depends on it.
let package = Package(
    name: "LottiesWakeCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "LottiesWakeCore", targets: ["LottiesWakeCore"])
    ],
    targets: [
        .target(name: "LottiesWakeCore", path: "Sources/LottiesWakeCore"),
        .testTarget(
            name: "LottiesWakeCoreTests",
            dependencies: ["LottiesWakeCore"],
            path: "Tests/LottiesWakeCoreTests"
        ),
    ]
)
