// The session page's speech services (design 12): the page's `VoiceHttp` request, made from the device. It goes
// straight to the service as a fetch would, without CORS. The page holds the keys; this only carries the
// request. https only, and no redirect away from https (android PageHttp.kt).
import Foundation
import GjetrCore

enum PageHttp {
    static let maxBytes = 24 * 1024 * 1024

    struct Refused: Error { let message: String }

    private final class NoDowngrade: NSObject, URLSessionTaskDelegate {
        func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest req: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(req.url?.scheme == "https" ? req : nil)
        }
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 120
        c.timeoutIntervalForResource = 180
        return URLSession(configuration: c, delegate: NoDowngrade(), delegateQueue: nil)
    }()

    /** The answer as the page's `VoiceHttpResponse` JSON text: `status`, `text`, and `bytes` (base64) for audio. */
    static func call(_ o: [String: Any]) async throws -> String {
        guard let s = o["url"] as? String else { throw Refused(message: "A request without a url.") }
        guard let url = URL(string: s), url.host != nil else { throw Refused(message: "Not an address: \(s)") }
        guard url.scheme == "https" else { throw Refused(message: "Only https: \(s)") }
        let method = o["method"] as? String ?? "GET"
        guard method == "GET" || method == "POST" else { throw Refused(message: "Only GET and POST.") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        for (k, v) in (o["headers"] as? [String: Any]) ?? [:] {
            if let v = v as? String { req.setValue(v, forHTTPHeaderField: k) }
        }
        if let type = o["contentType"] as? String { req.setValue(type, forHTTPHeaderField: "Content-Type") }
        if method == "POST" { req.httpBody = (o["body"] as? String).flatMap { Data(base64Encoded: $0) } ?? Data() }
        let (data, response) = try await session.data(for: req)
        guard data.count <= maxBytes else { throw Refused(message: "The answer is too big: \(data.count) bytes.") }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let binary = (o["binary"] as? Bool) == true
        if binary && (200..<300).contains(status) {
            return JSON.text(["status": status, "text": "", "bytes": data.base64EncodedString()] as [String: Any])
        }
        return JSON.text(["status": status, "text": String(decoding: data, as: UTF8.self)] as [String: Any])
    }
}
