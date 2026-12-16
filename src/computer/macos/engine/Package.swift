// swift-tools-version: 6.2
// Budingx private Computer Use helper for macOS.
// It links the vendored Peekaboo automation core source snapshot and has no network or upstream runtime dependency.

import PackageDescription

let approachableConcurrencySettings: [SwiftSetting] = [
    .enableExperimentalFeature("StrictConcurrency"),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
]

let package = Package(
    name: "BudingxComputerHelper",
    platforms: [
        .macOS(.v15),
    ],
    products: [
        .executable(name: "budingx-computer-helper", targets: ["BudingxComputerHelper"]),
    ],
    dependencies: [
        .package(path: "Core/PeekabooFoundation"),
        .package(path: "Core/PeekabooProtocols"),
        .package(path: "Core/PeekabooAutomationKit"),
        .package(path: "Dependencies/AXorcist"),
        .package(path: "Dependencies/swift-log"),
        .package(path: "Dependencies/swift-algorithms"),
    ],
    targets: [
        .executableTarget(
            name: "BudingxComputerHelper",
            dependencies: [
                .product(name: "PeekabooFoundation", package: "PeekabooFoundation"),
                .product(name: "PeekabooProtocols", package: "PeekabooProtocols"),
                .product(name: "PeekabooAutomationKit", package: "PeekabooAutomationKit"),
                .product(name: "AXorcist", package: "AXorcist"),
                .product(name: "Logging", package: "swift-log"),
                .product(name: "Algorithms", package: "swift-algorithms"),
            ],
            path: "Helper/Sources",
            swiftSettings: approachableConcurrencySettings),
        .testTarget(
            name: "HelperTests",
            dependencies: [
                "BudingxComputerHelper",
                .product(name: "PeekabooAutomationKit", package: "PeekabooAutomationKit"),
            ],
            path: "Helper/Tests"),
    ],
    swiftLanguageModes: [.v6])
