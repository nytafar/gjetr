// One protocol 3 link to the host over a plain WebSocket (ADR-0017: no Noise, no relay in the first
// version), ported from android/core Link3.kt without its v1 shim: the shell has no CallClient to feed, so
// what the shell opens (welcome, lines, host.settings, term.*, usage, error, ack) goes to [onShell] as
// protocol 3 messages, and the store's (sub.*, rep, term.info) to Subs3.
//
// Network.framework (NWConnection + NWProtocolWebSocket), not URLSession: App Transport Security does not
// apply to it, so `ws://100.x` over Tailscale needs no exception (research/ios-shell-platform.md §1).
import Foundation
import Network
import os

public struct DeviceInfo {
    public let kind: String
    public let name: String
    public let appName: String
    public let appVersion: String

    public init(kind: String = "phone", name: String, appName: String = "gjetr-ios", appVersion: String) {
        self.kind = kind
        self.name = name
        self.appName = appName
        self.appVersion = appVersion
    }
}

public enum LinkEnd: Equatable {
    /** Closed by the host or the network, with the close code when one came. */
    case closed(code: Int?, reason: String)
    /** The host does not know this device (4001). */
    case notPaired
    /** The host speaks v1 only (4401 before welcome). */
    case hostTooOld
}

public final class Link3 {
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "link")
    /** The most terminal bytes one frame carries (framing.ts `MAX_TERM_DATA`). */
    public static let maxTermData = 60 * 1024
    public static let pingInterval: Double = 10

    public let queue = DispatchQueue(label: "gjetr.link3")
    private let endpoint: Endpoint
    private let device: DeviceInfo
    private let caps: [String]
    private let subs: Subs3
    private var conn: NWConnection?
    private let parts = Parts3()
    private var portToken: AnyObject?
    private var welcomed = false
    private var ended = false
    private var pingTimer: DispatchSourceTimer?
    private var awaitingPong = false
    private var connectTimer: DispatchWorkItem?

    /** A shell-opened control message (welcome first). Called on [queue]. */
    public var onShell: ((Control3) -> Void)?
    /** A terminal frame without its type byte: `[streamId u32 LE][kind][payload]`. Called on [queue]. */
    public var onTerm: ((Data) -> Void)?
    /** The link ended, once. Called on [queue]. */
    public var onEnd: ((LinkEnd) -> Void)?

    public init(endpoint: Endpoint, device: DeviceInfo, caps: [String], subs: Subs3) {
        self.endpoint = endpoint
        self.device = device
        self.caps = caps
        self.subs = subs
    }

    public func start(timeout: Double = 10) {
        guard let url = URL(string: endpoint.url) else {
            queue.async { self.finish(.closed(code: nil, reason: "bad endpoint")) }
            return
        }
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 1 << 20
        ws.setSubprotocols([Wire3.subprotocol])
        let params: NWParameters = endpoint.scheme == "wss" ? .tls : .tcp
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        let c = NWConnection(to: .url(url), using: params)
        conn = c
        c.stateUpdateHandler = { [weak self] state in self?.state(state) }
        let t = DispatchWorkItem { [weak self] in
            guard let self, !self.welcomed else { return }
            self.close(code: 1000, reason: "no answer")
            self.finish(.closed(code: nil, reason: "no answer from the host within \(Int(timeout)) s"))
        }
        connectTimer = t
        queue.asyncAfter(deadline: .now() + timeout, execute: t)
        c.start(queue: queue)
    }

    private func state(_ s: NWConnection.State) {
        switch s {
        case .ready:
            hello()
            receive()
        case .waiting(let e):
            // No route (Tailscale off, no network): give up now; the owner retries.
            Self.log.info("link waiting: \(String(describing: e), privacy: .public)")
            conn?.cancel()
            finish(.closed(code: nil, reason: "waiting: \(e)"))
        case .failed(let e):
            finish(.closed(code: nil, reason: "\(e)"))
        case .cancelled:
            finish(.closed(code: nil, reason: "cancelled"))
        default:
            break
        }
    }

    private func hello() {
        var body: [String: Any] = [
            "token": endpoint.token,
            "device": ["kind": device.kind, "name": String(device.name.prefix(100))],
            "app": ["name": device.appName, "version": device.appVersion],
            "caps": caps,
        ]
        let port: Subs3.Port = { [weak self] header, b in
            guard let self else { return false }
            return self.put(header, b)
        }
        portToken = subs.attach(port) { held in
            if !held.isEmpty { body["subs"] = held }
            let ok = self.put(["t": "hello"], JSON.text(body))
            if ok {
                self.sendLock.lock()
                self.sendable = !self.ended
                self.sendLock.unlock()
            }
            return ok
        }
        startPing()
    }

    // ---------- sending ----------

    /**
     * One message's parts (FLAG_MORE) or one frame's pieces go out back to back: callers on other threads wait.
     * NWConnection keeps the order of the sends, so holding the lock across the enqueues is enough.
     */
    private let sendLock = NSLock()
    /** Sends may go out: hello has gone and the link has not ended (nothing may go ahead of hello). Under [sendLock]. */
    private var sendable = false

    /** One control message, in parts when it is long. Any thread. */
    @discardableResult
    public func put(_ header: [String: Any], _ body: String?) -> Bool {
        let isHello = header["t"] as? String == "hello"
        do {
            let parts = try Wire3.controlParts(header, body: Data((body ?? "").utf8))
            sendLock.lock()
            defer { sendLock.unlock() }
            // Before hello only hello: anything else first would be a protocol error (4400) on the new link.
            guard let c = conn, isHello || sendable else { return false }
            for p in parts { sendBinary(c, p) }
            return true
        } catch {
            return false
        }
    }

    /** A terminal frame (`[streamId][kind][payload]`, without the type byte), in pieces when it is long. */
    public func sendTerm(_ frame: Data) {
        sendLock.lock()
        defer { sendLock.unlock() }
        guard let c = conn, sendable else { return }
        let h = 5
        if frame.count <= h + Self.maxTermData {
            sendBinary(c, Data([Wire3.typeTerm]) + frame)
            return
        }
        let head = frame.prefix(h)
        var at = h
        while at < frame.count {
            let end = min(frame.count, at + Self.maxTermData)
            sendBinary(c, Data([Wire3.typeTerm]) + head + frame.subdata(in: at..<end))
            at = end
        }
    }

    private func sendBinary(_ c: NWConnection, _ data: Data) {
        let meta = NWProtocolWebSocket.Metadata(opcode: .binary)
        let ctx = NWConnection.ContentContext(identifier: "binary", metadata: [meta])
        c.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in })
    }

    public func close(code: Int = 1000, reason: String = "closed") {
        queue.async {
            guard let c = self.conn, !self.ended else { return }
            let meta = NWProtocolWebSocket.Metadata(opcode: .close)
            meta.closeCode = code == 1000 ? .protocolCode(.normalClosure) : .privateCode(UInt16(code))
            let ctx = NWConnection.ContentContext(identifier: "close", metadata: [meta])
            // The close frame goes out first; the connection is cancelled once it has (or after a second).
            c.send(content: Data(reason.utf8), contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in c.cancel() })
            self.queue.asyncAfter(deadline: .now() + 1) { if c.state != .cancelled { c.cancel() } }
            self.finish(.closed(code: code, reason: reason), cancel: false)
        }
    }

    // ---------- receiving ----------

    private func receive() {
        conn?.receiveMessage { [weak self] data, context, _, error in
            guard let self, !self.ended else { return }
            if let error {
                self.finish(.closed(code: nil, reason: "\(error)"))
                return
            }
            let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            switch meta?.opcode {
            case .binary?:
                if let data { self.received(data) }
            case .text?:
                self.refuse("a text message")
                return
            case .close?:
                let code: Int? = meta.map { m in
                    switch m.closeCode {
                    case .protocolCode(let p): return Int(p.rawValue)
                    case .applicationCode(let a): return Int(a)
                    case .privateCode(let p): return Int(p)
                    @unknown default: return 0
                    }
                }
                let reason = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
                self.conn?.cancel()
                self.ended(code: code, reason: reason)
                return
            case .pong?:
                self.awaitingPong = false
            default:
                break
            }
            self.receive()
        }
    }

    private func refuse(_ why: String) {
        close(code: Close3.protocolError, reason: String(why.prefix(100)))
    }

    private func received(_ data: Data) {
        let m: Transport3
        do {
            m = try Wire3.decode(data)
        } catch {
            return refuse((error as? WireError)?.message ?? "bad message")
        }
        switch m {
        case .term:
            onTerm?(data.dropFirst())
        case .pipe:
            break
        case .control(let c):
            let whole: Control3?
            do {
                whole = try parts.add(c)
            } catch {
                return refuse((error as? WireError)?.message ?? "parts")
            }
            if let whole { control(whole) }
        }
    }

    private func control(_ m: Control3) {
        switch m.t {
        case "welcome":
            welcomed = true
            connectTimer?.cancel()
            onShell?(m)
        case "sub.snap", "sub.patch", "sub.end", "term.info":
            subs.onControl(m, from: portToken)
        case "rep":
            subs.onControl(m, from: portToken)
        case "ping":
            put(["t": "pong"], m.body.isEmpty ? nil : m.bodyText)
        case "pong":
            break
        default:
            onShell?(m)
        }
    }

    // ---------- liveness ----------

    private func startPing() {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + Self.pingInterval, repeating: Self.pingInterval)
        t.setEventHandler { [weak self] in
            guard let self, let c = self.conn, !self.ended else { return }
            if self.awaitingPong {
                Self.log.info("no pong: the link is dead")
                c.cancel()
                self.finish(.closed(code: nil, reason: "no pong"))
                return
            }
            self.awaitingPong = true
            let meta = NWProtocolWebSocket.Metadata(opcode: .ping)
            meta.setPongHandler(self.queue) { [weak self] _ in self?.awaitingPong = false }
            let ctx = NWConnection.ContentContext(identifier: "ping", metadata: [meta])
            c.send(content: Data(), contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in })
        }
        pingTimer = t
        t.resume()
    }

    private func ended(code: Int?, reason: String) {
        if !welcomed {
            if code == Close3.authTimeout { return finish(.hostTooOld) }
            if code == Close3.notPaired { return finish(.notPaired) }
        }
        finish(.closed(code: code, reason: reason))
    }

    private func finish(_ end: LinkEnd, cancel: Bool = true) {
        if ended { return }
        ended = true
        sendLock.lock()
        sendable = false
        sendLock.unlock()
        connectTimer?.cancel()
        pingTimer?.cancel()
        pingTimer = nil
        subs.detach(portToken)
        conn?.stateUpdateHandler = nil
        if cancel, conn?.state != .cancelled { conn?.cancel() }
        onEnd?(end)
    }
}
