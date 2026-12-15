// swift-tools-version: 6.2
// Local trimmed manifest for the vendored swift-algorithms package.
// RandomSample.swift (which requires swift-numerics) is omitted because no helper code uses it.

import PackageDescription

let package = Package(
    name: "swift-algorithms",
    products: [
        .library(
            name: "Algorithms",
            targets: ["Algorithms"]),
    ],
    targets: [
        .target(
            name: "Algorithms",
            path: "Sources/Algorithms"),
    ],
    swiftLanguageModes: [.v5])
