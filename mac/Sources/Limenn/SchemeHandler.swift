import Foundation
import LimennCore
@preconcurrency import WebKit

/// Serves `limenn://app/…` from the web folder inside the app bundle. Nothing else is reachable through it.
@MainActor
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: WebRoot
    private var running = Set<ObjectIdentifier>()
    private let io = DispatchQueue(label: "io.limenn.scheme", qos: .userInitiated, attributes: .concurrent)
    nonisolated private static let chunk = 4 * 1024 * 1024

    init(root: WebRoot) {
        self.root = root
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        running.insert(id)
        guard let url = task.request.url, (task.request.httpMethod ?? "GET") == "GET", let file = root.file(for: url) else {
            return fail(task, code: 404)
        }
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
        let headers = [
            "Content-Type": WebRoot.mimeType(for: file),
            "Content-Length": String(size),
            "Content-Security-Policy": WebRoot.contentSecurityPolicy,
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
        ]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        // Large files (the models) are streamed in chunks off the main thread.
        io.async { [weak self] in
            guard let handle = try? FileHandle(forReadingFrom: file) else {
                DispatchQueue.main.async { self?.finish(task, error: URLError(.cannotOpenFile)) }
                return
            }
            defer { try? handle.close() }
            while true {
                let data: Data
                do { data = try handle.read(upToCount: Self.chunk) ?? Data() } catch {
                    DispatchQueue.main.async { self?.finish(task, error: error) }
                    return
                }
                if data.isEmpty { break }
                var stopped = false
                DispatchQueue.main.sync {
                    guard let self, self.running.contains(id) else { stopped = true; return }
                    task.didReceive(data)
                }
                if stopped { return }
            }
            DispatchQueue.main.async { self?.finish(task, error: nil) }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running.remove(ObjectIdentifier(task))
    }

    private func finish(_ task: WKURLSchemeTask, error: Error?) {
        // Calling a task after WebKit stopped it raises an exception, so only finish tasks still running.
        guard running.remove(ObjectIdentifier(task)) != nil else { return }
        if let error { task.didFailWithError(error) } else { task.didFinish() }
    }

    private func fail(_ task: WKURLSchemeTask, code: Int) {
        guard running.contains(ObjectIdentifier(task)), let url = task.request.url else { return }
        task.didReceive(HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Length": "0"])!)
        finish(task, error: nil)
    }
}
