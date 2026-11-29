// swift-tools-version: 5.9
import PackageDescription

// The pure, Foundation-only part of the iPhone wake word prototype (docs/design/51-wake-word.md section 15): reading
// Vosk's answers, the wake matcher, the ring buffer, the grammar words, and the guided test (prompts, scoring, report).
// No UIKit, no audio, no Vosk, so `swift test` runs it on a Linux runner (.github/workflows/ios-wake-spike.yml, job
// `core`). Only the prototype package (../Package.swift) depends on it; a normal build never references either.
let package = Package(
    name: "LottiesWakeSpikeCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "LottiesWakeSpikeCore", targets: ["LottiesWakeSpikeCore"])
    ],
    targets: [
        .target(name: "LottiesWakeSpikeCore", path: "Sources/LottiesWakeSpikeCore"),
        .testTarget(
            name: "LottiesWakeSpikeCoreTests",
            dependencies: ["LottiesWakeSpikeCore"],
            path: "Tests/LottiesWakeSpikeCoreTests"
        ),
    ]
)
