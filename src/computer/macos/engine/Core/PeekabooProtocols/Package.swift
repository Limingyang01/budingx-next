// swift-tools-version: 6.2
// Local trimmed manifest for the vendored PeekabooProtocols snapshot.

import PackageDescription

let approachableConcurrencySettings: [SwiftSetting] = [
    .enableExperimentalFeature("StrictConcurrency"),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
]

let protocolTargetSettings = approachableConcurrencySettings + [
    .defaultIsolation(MainActor.self),
]

let package = Package(
    name: "PeekabooProtocols",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "PeekabooProtocols",
            targets: ["PeekabooProtocols"]),
    ],
    dependencies: [
        .package(path: "../PeekabooFoundation"),
    ],
    targets: [
        .target(
            name: "PeekabooProtocols",
            dependencies: [
                .product(name: "PeekabooFoundation", package: "PeekabooFoundation"),
            ],
            path: "Sources/PeekabooProtocols",
            swiftSettings: protocolTargetSettings),
    ],
    swiftLanguageModes: [.v6])
