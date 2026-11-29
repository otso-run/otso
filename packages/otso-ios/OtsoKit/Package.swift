// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "OtsoKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "OtsoKit", targets: ["OtsoKit"])],
    dependencies: [.package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.7.3")],
    targets: [
        .target(name: "OtsoKit", dependencies: [.product(name: "Markdown", package: "swift-markdown")]),
        .testTarget(name: "OtsoKitTests", dependencies: ["OtsoKit"]),
    ],
    swiftLanguageVersions: [.v5]
)
