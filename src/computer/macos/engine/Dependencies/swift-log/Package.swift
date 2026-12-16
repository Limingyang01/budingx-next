// swift-tools-version: 6.2
// Local trimmed manifest for the vendored swift-log Logging target.

import PackageDescription

let package = Package(
    name: "swift-log",
    products: [
        .library(name: "Logging", targets: ["Logging"]),
    ],
    targets: [
        .target(
            name: "Logging",
            dependencies: [],
            path: "Sources/Logging",
            exclude: ["CMakeLists.txt"],
            swiftSettings: [
                .enableUpcomingFeature("ExistentialAny"),
                .enableUpcomingFeature("MemberImportVisibility"),
                .enableUpcomingFeature("InternalImportsByDefault"),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
                .unsafeFlags(["-Xfrontend", "-require-explicit-sendable"]),
            ]),
    ],
    swiftLanguageModes: [.v6])
