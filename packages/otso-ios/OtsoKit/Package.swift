// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "OtsoKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "OtsoKit", targets: ["OtsoKit"]),
        // The drafts hub client, kept apart so the share extension and widget don't carry Automerge.
        .library(name: "OtsoDrafts", targets: ["OtsoDrafts"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.7.3"),
        .package(url: "https://github.com/automerge/automerge-swift.git", from: "0.7.2"),
    ],
    targets: [
        .target(name: "OtsoKit", dependencies: [.product(name: "Markdown", package: "swift-markdown")]),
        .target(name: "OtsoDrafts", dependencies: ["OtsoKit", .product(name: "Automerge", package: "automerge-swift")]),
        .testTarget(name: "OtsoKitTests", dependencies: ["OtsoKit"]),
        .testTarget(name: "OtsoDraftsTests", dependencies: ["OtsoDrafts", "OtsoKit"]),
    ],
    swiftLanguageVersions: [.v5]
)
