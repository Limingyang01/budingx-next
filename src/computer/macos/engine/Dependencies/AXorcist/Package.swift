// swift-tools-version: 6.2
// Local trimmed manifest for the vendored AXorcist library target.

import PackageDescription

let approachableConcurrencySettings: [SwiftSetting] = [
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
    .defaultIsolation(MainActor.self),
]

let package = Package(
    name: "axPackage",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(name: "AXorcist", targets: ["AXorcist"]),
    ],
    dependencies: [
        .package(path: "../swift-log"),
    ],
    targets: [
        .target(
            name: "AXorcist",
            dependencies: [
                .product(name: "Logging", package: "swift-log"),
            ],
            path: "Sources/AXorcist",
            swiftSettings: approachableConcurrencySettings
        ),
    ],
    swiftLanguageModes: [.v6])
