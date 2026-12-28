// swift-tools-version: 6.2
// Local trimmed manifest for the vendored PeekabooAutomationKit snapshot.
// Only the production library target is built; upstream tests and test support are excluded.

import PackageDescription

let approachableConcurrencySettings: [SwiftSetting] = [
    .enableExperimentalFeature("StrictConcurrency"),
    .enableExperimentalFeature("SwiftTesting"),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
]

let kitTargetSettings = approachableConcurrencySettings + [
    .unsafeFlags(["-parse-as-library"]),
]

let package = Package(
    name: "PeekabooAutomationKit",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "PeekabooAutomationKit",
            targets: ["PeekabooAutomationKit"]),
    ],
    dependencies: [
        .package(path: "../PeekabooFoundation"),
        .package(path: "../PeekabooProtocols"),
        .package(path: "../../Dependencies/AXorcist"),
        .package(path: "../../Dependencies/swift-algorithms"),
    ],
    targets: [
        .target(
            name: "PeekabooAutomationKit",
            dependencies: [
                .product(name: "PeekabooFoundation", package: "PeekabooFoundation"),
                .product(name: "PeekabooProtocols", package: "PeekabooProtocols"),
                .product(name: "AXorcist", package: "AXorcist"),
                .product(name: "Algorithms", package: "swift-algorithms"),
            ],
            path: "Sources",
            exclude: ["Core/README.md"],
            swiftSettings: kitTargetSettings),
    ],
    swiftLanguageModes: [.v6])
