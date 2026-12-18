// Terminal streams over the host link (spec 04, 4.4), ported from android/core TermStreams.kt and
// TermFrames.kt. The host relays hc's framed `terminal.attach`, so this is hc's viewer contract:
//
//  - `term.attach` → `term.attached{streamId}`; then the first paint and the program's bytes as DATA.
//  - The client sends CREDIT for the bytes it has written into its emulator, and only then
//    ([TermStream.written]); hc starts every stream with 256 KiB and repaints past 4 MiB behind.
//  - Keys go as DATA; AUTOMATIC_INPUT only when the attach confirmed it.
//  - Streams die with the link. After the next welcome every open stream attaches again with its latest
//    size; hc's first paint makes replay unnecessary. `term.closed` waits for term.info to say the terminal
//    is live again.
//
// Everything runs on [queue]; the handle's methods hop onto it.
import Foundation

public enum TermFrames {
    public static let data: UInt8 = 0
    public static let credit: UInt8 = 1
    public static let resize: UInt8 = 3
    public static let focus: UInt8 = 4
    public static let automaticInput: UInt8 = 6
    public static let header = 5

    public static func encode(_ streamId: UInt32, _ kind: UInt8, _ payload: Data = Data()) -> Data {
        var out = Data(capacity: header + payload.count)
        withUnsafeBytes(of: streamId.littleEndian) { out.append(contentsOf: $0) }
        out.append(kind)
        out.append(payload)
        return out
    }

    public static func decode(_ b: Data) -> (streamId: UInt32, kind: UInt8, payload: Data)? {
        guard b.count >= header else { return nil }
        let s = b.startIndex
        let id = UInt32(b[s]) | UInt32(b[s + 1]) << 8 | UInt32(b[s + 2]) << 16 | UInt32(b[s + 3]) << 24
        return (id, b[s + 4], Data(b[(s + 5)...]))
    }

    public static func u32(_ v: UInt32) -> Data { withUnsafeBytes(of: v.littleEndian) { Data($0) } }

    public static func resizePayload(cols: Int, rows: Int) -> Data {
        Data([UInt8(cols & 0xff), UInt8(cols >> 8 & 0xff), UInt8(rows & 0xff), UInt8(rows >> 8 & 0xff)])
    }

    public static func readResize(_ p: Data) -> (cols: Int, rows: Int)? {
        guard p.count == 4 else { return nil }
        let b = [UInt8](p)
        return (Int(b[0]) | Int(b[1]) << 8, Int(b[2]) | Int(b[3]) << 8)
    }
}

public enum TermStreamState: Equatable {
    case waiting
    case attaching
    case live(streamId: UInt32, observe: Bool, automaticInput: Bool)
    case closed(reason: String)
    case failed(code: String, message: String)
    case detached
}

/** What an emulator gets from its stream, in order, on the main thread. */
public protocol TermSink: AnyObject {
    /** A new attachment starts; hc's first paint follows. Start clean. */
    func termStart()
    /** The program's bytes. Call [done] once they are in the emulator (the credit goes back then). */
    func termData(_ bytes: Data, done: @escaping () -> Void)
    func termResize(cols: Int, rows: Int)
    func termState(_ state: TermStreamState)
}

public final class TermStreams {
    protocol Port: AnyObject {
        func termSend(_ t: String, _ body: [String: Any])
        func termBinary(_ frame: Data)
        func termWatch(_ addr: String, _ there: @escaping () -> Void) -> () -> Void
    }

    public static let maxData = 64 * 1024
    public static let maxEarlyBytes = 1024 * 1024
    public static let retrySeconds = 2.0

    weak var port: Port?
    let queue = DispatchQueue(label: "gjetr.terms")
    private var open: [TermStream] = []
    private var byId: [UInt32: TermStream] = [:]
    private var byReq: [String: TermStream] = [:]
    private var early: [UInt32: [Data]] = [:]
    private var earlyBytes = 0
    private var ready = false
    private var termEnabled = false
    private var nextReq = 0

    /** Opens a stream on [addr] at [cols]×[rows]. Attaches now or after the next welcome. */
    public func open(addr: String, cols: Int, rows: Int, observe: Bool = false, history: Int? = 2000, sink: TermSink) -> TermStream {
        let s = TermStream(owner: self, addr: addr, cols: cols, rows: rows, observe: observe, history: history, sink: sink)
        queue.async {
            self.open.append(s)
            self.attach(s)
        }
        s.unwatch = port?.termWatch(addr) { [weak self] in self?.queue.async { self?.termLive(addr) } }
        return s
    }

    func welcomed(termEnabled: Bool) {
        queue.async {
            self.ready = true
            self.termEnabled = termEnabled
            // A new link: stream ids of the old one mean nothing here.
            self.byId.removeAll()
            self.early.removeAll()
            self.earlyBytes = 0
            for s in self.open {
                s.streamId = nil
                self.attach(s)
            }
        }
    }

    func linkLost() {
        queue.async {
            self.ready = false
            self.byId.removeAll()
            self.byReq.removeAll()
            self.early.removeAll()
            self.earlyBytes = 0
            for s in self.open {
                s.streamId = nil
                s.reqId = nil
                s.set(.waiting)
            }
        }
    }

    private func termLive(_ addr: String) {
        let now = Date().timeIntervalSince1970
        for s in open where s.addr == addr {
            switch s.state {
            case .closed, .failed: break
            default: continue
            }
            let wait = s.lastAttempt + Self.retrySeconds - now
            if wait > 0 {
                if !s.retryHeld {
                    s.retryHeld = true
                    queue.asyncAfter(deadline: .now() + wait) {
                        s.retryHeld = false
                        self.termLive(addr)
                    }
                }
                continue
            }
            attach(s)
        }
    }

    func onShell(_ t: String, _ b: [String: Any]) {
        queue.async {
            switch t {
            case "term.attached":
                guard let reqId = b["reqId"] as? String, let id = JSON.int64(b["streamId"]).map({ UInt32(truncatingIfNeeded: $0) }) else { return }
                let s = self.byReq.removeValue(forKey: reqId)
                if let s, !s.closed, s.reqId == reqId {
                    s.reqId = nil
                    s.streamId = id
                    self.byId[id] = s
                    s.automaticInput = (b["automaticInput"] as? Bool) ?? false
                    s.set(.live(streamId: id, observe: (b["observe"] as? Bool) ?? false, automaticInput: s.automaticInput))
                    s.emit { $0.termStart() }
                    for f in self.early.removeValue(forKey: id) ?? [] { self.deliver(s, f) }
                } else {
                    self.port?.termSend("term.detach", ["streamId": id])
                    if let gone = self.early.removeValue(forKey: id) { self.earlyBytes -= gone.reduce(0) { $0 + $1.count } }
                }
                if self.byReq.isEmpty {
                    self.early.removeAll()
                    self.earlyBytes = 0
                }
            case "term.closed":
                guard let id = JSON.int64(b["streamId"]).map({ UInt32(truncatingIfNeeded: $0) }), let s = self.byId.removeValue(forKey: id) else { return }
                s.streamId = nil
                s.set(.closed(reason: b["reason"] as? String ?? "closed"))
            case "error":
                guard let reqId = b["reqId"] as? String, let s = self.byReq.removeValue(forKey: reqId) else { return }
                if s.reqId == reqId {
                    s.reqId = nil
                    s.set(.failed(code: b["code"] as? String ?? "error", message: b["message"] as? String ?? ""))
                }
            default:
                break
            }
        }
    }

    /** A terminal frame off the link (without the type byte). Called on the host's queue. */
    func onFrame(_ frame: Data) {
        let copy = Data(frame)
        queue.async {
            guard let f = TermFrames.decode(copy) else { return }
            guard let s = self.byId[f.streamId] else {
                if !self.byReq.isEmpty, self.earlyBytes + copy.count <= Self.maxEarlyBytes {
                    self.early[f.streamId, default: []].append(copy)
                    self.earlyBytes += copy.count
                }
                return
            }
            self.deliver(s, copy)
        }
    }

    private func deliver(_ s: TermStream, _ bytes: Data) {
        guard let f = TermFrames.decode(bytes) else { return }
        switch f.kind {
        case TermFrames.data where !f.payload.isEmpty:
            let id = f.streamId
            let n = f.payload.count
            s.emit { sink in
                sink.termData(f.payload) { [weak s] in s?.written(id, n) }
            }
        case TermFrames.resize:
            if let r = TermFrames.readResize(f.payload) { s.emit { $0.termResize(cols: r.cols, rows: r.rows) } }
        default:
            break
        }
    }

    fileprivate func attach(_ s: TermStream) {
        if s.closed { return }
        if let r = s.reqId { byReq.removeValue(forKey: r) }
        s.reqId = nil
        guard ready, let port else { return s.set(.waiting) }
        guard termEnabled else { return s.set(.failed(code: "unsupported", message: "the host does not stream terminals")) }
        nextReq += 1
        let reqId = "ios-t\(nextReq)"
        s.reqId = reqId
        s.lastAttempt = Date().timeIntervalSince1970
        byReq[reqId] = s
        s.set(.attaching)
        var body: [String: Any] = ["reqId": reqId, "addr": s.addr, "cols": s.cols, "rows": s.rows, "observe": s.observe]
        if let h = s.history { body["history"] = h }
        port.termSend("term.attach", body)
    }

    fileprivate func detachCurrent(_ s: TermStream) {
        guard let id = s.streamId else { return }
        s.streamId = nil
        byId.removeValue(forKey: id)
        port?.termSend("term.detach", ["streamId": id])
    }

    fileprivate func remove(_ s: TermStream) {
        open.removeAll { $0 === s }
    }

    /** One stream's handle. Safe to call from any thread. */
    public final class TermStream {
        public let addr: String
        fileprivate weak var owner: TermStreams?
        fileprivate var cols: Int
        fileprivate var rows: Int
        fileprivate var observe: Bool
        fileprivate let history: Int?
        fileprivate weak var sink: TermSink?
        fileprivate var streamId: UInt32?
        fileprivate var reqId: String?
        fileprivate var closed = false
        fileprivate var automaticInput = false
        fileprivate var lastAttempt: Double = 0
        fileprivate var retryHeld = false
        fileprivate var unwatch: (() -> Void)?
        public fileprivate(set) var state: TermStreamState = .waiting

        fileprivate init(owner: TermStreams, addr: String, cols: Int, rows: Int, observe: Bool, history: Int?, sink: TermSink) {
            self.owner = owner
            self.addr = addr
            self.cols = cols
            self.rows = rows
            self.observe = observe
            self.history = history
            self.sink = sink
        }

        fileprivate func set(_ s: TermStreamState) {
            state = s
            emit { $0.termState(s) }
        }

        fileprivate func emit(_ f: @escaping (TermSink) -> Void) {
            DispatchQueue.main.async { [weak self] in
                if let sink = self?.sink { f(sink) }
            }
        }

        fileprivate func written(_ id: UInt32, _ n: Int) {
            owner?.queue.async { [weak self] in
                guard let self, self.streamId == id, n > 0 else { return }
                self.owner?.port?.termBinary(TermFrames.encode(id, TermFrames.credit, TermFrames.u32(UInt32(n))))
            }
        }

        /** Keys typed by the person. Dropped while observing or not attached. */
        public func input(_ bytes: Data) { send(bytes, automatic: false) }

        /** The emulator's own replies to queries; DATA unless the attach confirmed `automaticInput`. */
        public func automatic(_ bytes: Data) { send(bytes, automatic: true) }

        private func send(_ bytes: Data, automatic: Bool) {
            if bytes.isEmpty { return }
            owner?.queue.async { [weak self] in
                guard let self, case .live(let id, let observe, _) = self.state, !observe, self.streamId == id else { return }
                let kind = automatic && self.automaticInput ? TermFrames.automaticInput : TermFrames.data
                var at = 0
                while at < bytes.count {
                    let end = min(bytes.count, at + TermStreams.maxData)
                    self.owner?.port?.termBinary(TermFrames.encode(id, kind, bytes.subdata(in: at..<end)))
                    at = end
                }
            }
        }

        /** The view's grid. Sent as RESIZE while active and attached; otherwise kept for the next attach. */
        public func resize(cols: Int, rows: Int) {
            guard (1...65535).contains(cols), (1...65535).contains(rows) else { return }
            owner?.queue.async { [weak self] in
                guard let self, self.cols != cols || self.rows != rows else { return }
                self.cols = cols
                self.rows = rows
                if case .live(let id, let observe, _) = self.state, !observe {
                    self.owner?.port?.termBinary(TermFrames.encode(id, TermFrames.resize, TermFrames.resizePayload(cols: cols, rows: rows)))
                }
            }
        }

        public func focus(_ focused: Bool) {
            owner?.queue.async { [weak self] in
                guard let self, case .live(let id, let observe, _) = self.state, !observe else { return }
                self.owner?.port?.termBinary(TermFrames.encode(id, TermFrames.focus, Data([focused ? 1 : 0])))
            }
        }

        /** Detaches for good. */
        public func close() {
            unwatch?()
            unwatch = nil
            owner?.queue.async { [weak self] in
                guard let self, let owner = self.owner, !self.closed else { return }
                self.closed = true
                owner.remove(self)
                if let r = self.reqId { owner.byReq.removeValue(forKey: r) }
                self.reqId = nil
                owner.detachCurrent(self)
                self.set(.detached)
            }
        }
    }
}
