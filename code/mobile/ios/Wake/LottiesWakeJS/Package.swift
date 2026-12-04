// swift-tools-version: 5.9
import PackageDescription

// The JavaScriptCore host of T10's wake word core (docs/design/51-wake-word.md D3): one JSVirtualMachine and JSContext
// per session on its own serial queue, strings in and out, a 2 s limit per call. A package of its own (no Vosk, no
// UIKit) so `swift test` runs on macOS and `xcodebuild test` on an iOS simulator in CI (.github/workflows/ios-wake.yml,
// job `js`): the vector file of the same commit (17.3.5) must give byte-equal answers through the real JavaScriptCore.
// Only the wake package (../Package.swift) depends on it; a normal build never references it.
let package = Package(
    name: "LottiesWakeJS",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "LottiesWakeJS", targets: ["LottiesWakeJS"])
    ],
    targets: [
        .target(name: "LottiesWakeJS", path: "Sources/LottiesWakeJS"),
        .testTarget(name: "LottiesWakeJSTests", dependencies: ["LottiesWakeJS"], path: "Tests/LottiesWakeJSTests"),
    ]
)
