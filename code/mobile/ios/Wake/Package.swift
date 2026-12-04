// swift-tools-version: 5.9
import PackageDescription

// T10, hands-free logging on a locked iPhone (docs/design/51-wake-word.md section 17, package P2). NOT part of the
// normal app: only the wake workflow (.github/workflows/ios-wake.yml) adds this package to CapApp-SPM, after
// scripts/prepare_wake_variant.py has placed the Vosk library built from source (Vendor/libvosk.xcframework), its header
// (Sources/CVosk/include/vosk_api.h) and the bundle (Sources/LottiesWake/Bundle: both checked models, the core bundle
// lotties-wake-core.js, build.json, NOTICES.txt); all of them are generated and gitignored. A default build never
// references this package (code/mobile/ios/WakeSpike/scripts/check-app.sh `default` fails the build if it does).
// The pure logic is the local package LottiesWakeCore (Linux tests), the JavaScriptCore host the local package
// LottiesWakeJS (macOS and simulator tests).
let package = Package(
    name: "LottiesWake",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "LottiesWake", targets: ["LottiesWake"])
    ],
    dependencies: [
        .package(path: "LottiesWakeCore"),
        .package(path: "LottiesWakeJS"),
    ],
    targets: [
        .binaryTarget(name: "libvosk", path: "Vendor/libvosk.xcframework"),
        // The C API of the same commit as the library; the .c file is empty, the target only carries the header.
        .target(name: "CVosk", path: "Sources/CVosk"),
        .target(
            name: "LottiesWake",
            dependencies: [
                "CVosk", "libvosk",
                .product(name: "LottiesWakeCore", package: "LottiesWakeCore"),
                .product(name: "LottiesWakeJS", package: "LottiesWakeJS"),
            ],
            path: "Sources/LottiesWake",
            resources: [.copy("Bundle")],
            linkerSettings: [.linkedFramework("Accelerate"), .linkedLibrary("c++")]
        ),
    ]
)
