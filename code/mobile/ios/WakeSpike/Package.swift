// swift-tools-version: 5.9
import PackageDescription

// The iPhone wake word prototype (docs/design/51-wake-word.md section 15). NOT part of the normal app: only the
// prototype workflow (.github/workflows/ios-wake-spike.yml) adds this package to CapApp-SPM, after it has placed the
// Vosk library built from source (Vendor/libvosk.xcframework), its header (Sources/CVosk/include/vosk_api.h) and the
// checked models (Sources/LottiesWakeSpike/Bundle); all three are generated and gitignored. A default build never
// references this package (code/mobile/ios/WakeSpike/scripts/check-app.sh fails the build if it does). The pure logic
// (matcher, ring buffer, guided test) is the local package LottiesWakeSpikeCore, tested on its own in CI.
let package = Package(
    name: "LottiesWakeSpike",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "LottiesWakeSpike", targets: ["LottiesWakeSpike"])
    ],
    dependencies: [
        .package(path: "LottiesWakeSpikeCore")
    ],
    targets: [
        .binaryTarget(name: "libvosk", path: "Vendor/libvosk.xcframework"),
        // The C API of the same commit as the library; the .c file is empty, the target only carries the header.
        .target(name: "CVosk", path: "Sources/CVosk"),
        .target(
            name: "LottiesWakeSpike",
            dependencies: [
                "CVosk", "libvosk", .product(name: "LottiesWakeSpikeCore", package: "LottiesWakeSpikeCore"),
            ],
            path: "Sources/LottiesWakeSpike",
            resources: [.copy("Bundle")],
            linkerSettings: [.linkedFramework("Accelerate"), .linkedLibrary("c++")]
        ),
    ]
)
