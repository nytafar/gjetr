// A session's images as the pages ask for them (ADR-0018): an ordinary URL on the page's own origin,
// `/gjetr-image/<sessionKey>/<record>/<index>`, which the shell answers with bytes it fetches from the host
// (`session.readImage`) and keeps for a while. As android HostImages.kt; the WebKit side is PageWebView.swift.
import Foundation

/** One image of a session's transcript: the record that holds it and its place among the record's images. */
public struct ImageRef: Hashable {
    public static let prefix = "/gjetr-image/"
    public let sessionKey: String
    public let record: String
    public let index: Int

    public init(sessionKey: String, record: String, index: Int) {
        self.sessionKey = sessionKey
        self.record = record
        self.index = index
    }

    /** The image a path names, still encoded (a `/` inside a key is `%2F`); nil for any other or malformed path. */
    public init?(encodedPath: String) {
        guard encodedPath.hasPrefix(Self.prefix) else { return nil }
        let parts = encodedPath.dropFirst(Self.prefix.count).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, let key = parts[0].removingPercentEncoding, let record = parts[1].removingPercentEncoding,
              (1...200).contains(key.utf16.count), (1...200).contains(record.utf16.count),
              (1...6).contains(parts[2].count), parts[2].utf8.allSatisfy({ (48...57).contains($0) }), let index = Int(parts[2]) else { return nil }
        self.init(sessionKey: key, record: record, index: index)
    }

    /** The request for it (`session.readImage`). */
    public var request: String { JSON.text(["t": "session.readImage", "sessionKey": sessionKey, "record": record, "index": index]) }
}

public struct HostImage: Equatable {
    /** What a transcript holds. Nothing else is served on the page's origin: not SVG, which can carry script. */
    static let types: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]
    public let mediaType: String
    public let bytes: Data

    /** The host's answer (`{mediaType, data}`), or nil for another type or data that is not base64. */
    public init?(answer: String) {
        guard let o = JSON.parse(answer) as? [String: Any], let said = o["mediaType"] as? String, let data = o["data"] as? String else { return nil }
        var type = said.lowercased().split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        if type == "image/jpg" { type = "image/jpeg" }
        guard Self.types.contains(type), let bytes = Data(base64Encoded: data), !bytes.isEmpty else { return nil }
        mediaType = type
        self.bytes = bytes
    }
}

/**
 * The images the pages ask for: from what is kept (the least recently used goes first), or fetched once however
 * many ask at the same time. One the host cannot give is nil and not remembered, so a later ask tries again.
 */
@MainActor
public final class HostImages {
    private let fetch: (ImageRef) async -> HostImage?
    private let maxBytes: Int
    private var kept: [ImageRef: HostImage] = [:]
    /** Least recently used first. */
    private var order: [ImageRef] = []
    private var bytes = 0
    private var running: [ImageRef: Task<HostImage?, Never>] = [:]

    public init(maxBytes: Int = 32 * 1024 * 1024, fetch: @escaping (ImageRef) async -> HostImage?) {
        self.maxBytes = maxBytes
        self.fetch = fetch
    }

    public func get(_ ref: ImageRef) async -> HostImage? {
        if let image = kept[ref] {
            order.removeAll { $0 == ref }
            order.append(ref)
            return image
        }
        if let task = running[ref] { return await task.value }
        let task = Task { await fetch(ref) }
        running[ref] = task
        let image = await task.value
        running[ref] = nil
        if let image { keep(ref, image) }
        return image
    }

    private func keep(_ ref: ImageRef, _ image: HostImage) {
        guard image.bytes.count <= maxBytes else { return }
        kept[ref] = image
        order.append(ref)
        bytes += image.bytes.count
        while bytes > maxBytes {
            bytes -= kept.removeValue(forKey: order.removeFirst())?.bytes.count ?? 0
        }
    }
}
