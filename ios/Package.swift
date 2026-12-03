// swift-tools-version:5.9

import PackageDescription

let package = Package(
    name: "NFCPassportReader",
    platforms: [.iOS("16.4")],
    products: [
        .library(name: "NFCPassportReader", targets: ["NFCPassportReader"]),
    ],
    dependencies: [
        .package(url: "https://github.com/krzyzanowskim/OpenSSL-Package.git", exact: "3.6.2000"),
    ],
    targets: [
        .target(
            name: "NFCPassportReader",
            dependencies: [.product(name: "OpenSSL", package: "OpenSSL-Package")],
            path: "NFCPassportReader",
            exclude: ["LICENSE"]),
        .testTarget(
            name: "NFCPassportReaderTests",
            dependencies: ["NFCPassportReader", .product(name: "OpenSSL", package: "OpenSSL-Package")],
            path: "Tests"),
    ]
)
