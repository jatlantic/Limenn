import Foundation
import ImageIO
import Vision

/// Text recognition with Apple's Vision framework, on this Mac. Replaces the extension's Tesseract.
enum VisionOCR {
    static let languages = ["de-DE", "fr-FR", "it-IT", "en-US"]
    static let maxPages = 50
    static let maxBytes = 80 * 1024 * 1024

    static func recognize(_ data: Data) async throws -> String {
        guard data.count <= maxBytes else { throw BridgeError("Image too large for text recognition") }
        return try await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
                throw BridgeError("Unsupported image")
            }
            var pages: [String] = []
            for i in 0..<min(CGImageSourceGetCount(source), maxPages) {
                guard let image = CGImageSourceCreateImageAtIndex(source, i, nil) else { continue }
                pages.append(try text(in: image))
            }
            return pages.joined(separator: "\n\n")
        }.value
    }

    /// Vision loads its recognition models on first use in a process, which takes ~25 s. Do that early, quietly.
    static func warmUp() {
        Task.detached(priority: .background) {
            guard let ctx = CGContext(data: nil, width: 64, height: 32, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 32))
            if let image = ctx.makeImage() { _ = try? text(in: image) }
        }
    }

    private static func text(in image: CGImage) throws -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = languages
        request.automaticallyDetectsLanguage = true
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }
}
