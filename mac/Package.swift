// swift-tools-version:5.10
// The limenn Mac app. No third-party dependencies: only Apple frameworks (AppKit, SwiftUI, WebKit, CryptoKit,
// Security, Vision). Build the whole app with `npm run build:mac` from the repository root.
import PackageDescription

let package = Package(
    name: "Limenn",
    platforms: [.macOS(.v14)],
    targets: [
        // Security-relevant logic without UI, so it can be unit-tested: site policy, resource resolution,
        // message filtering, encrypted storage, folder confinement.
        .target(name: "LimennCore", path: "Sources/LimennCore"),
        .executableTarget(name: "Limenn", dependencies: ["LimennCore"], path: "Sources/Limenn"),
        .testTarget(name: "LimennCoreTests", dependencies: ["LimennCore"], path: "Tests/LimennCoreTests"),
    ]
)
