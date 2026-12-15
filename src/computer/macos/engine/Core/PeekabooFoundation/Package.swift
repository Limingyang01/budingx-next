// swift-tools-version: 6.2
// Local trimmed manifest for the vendored PeekabooFoundation snapshot.

import PackageDescription

let approachableConcurrencySettings: [SwiftSetting] = [
    .enableExperimentalFeature("StrictConcurrency"),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
]

let package = Package(
    name: "PeekabooFoundation",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "PeekabooFoundation",
            targets: ["PeekabooFoundation"]),
    ],
    dependencies: [],
    targets: [
        .target(
            name: "PeekabooFoundation",
            dependencies: [],
            path: "Sources/PeekabooFoundation",
            swiftSettings: approachableConcurrencySettings + [.unsafeFlags(["-parse-as-library"])]),
    ],
    swiftLanguageModes: [.v6])
