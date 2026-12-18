// The shell's one link to the paired host, kept up while the app is in front: it connects, retries after
// 1, 2 and 5 s and then every 5 s (as android ConnectionService), and holds what the shell itself opens
// (design 11's `opens: shell`): the host's name and version, the lines, the host's settings, usage, and the
// terminal streams. Everything the pages read goes through [subs] unopened.
//
// iOS freezes the app in the background (ADR-0017: no push in this version), so the owner stops the client
// when the scene leaves the front and starts it again when it comes back; the store's subscriptions resume
// from their epoch and rev in the next hello.
import Combine
import Foundation
import os

public enum LinkState: String {
    case down, connecting, up
}

public final class HostClient: ObservableObject {
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "host")
    public static let retryDelays: [Double] = [1, 2, 5]

    public let subs: Subs3
    public let terms: TermStreams
    private let device: DeviceInfo
    private let caps: [String]

    // Published on the main thread.
    @Published public private(set) var link: LinkState = .down
    @Published public private(set) var hostName: String?
    @Published public private(set) var hostVersion: String?
    @Published public private(set) var lines: [[String: Any]] = []
    @Published public private(set) var requireTap: Bool?
    @Published public private(set) var parkAfter: Int?
    /** The host's usage message, and when it came (UsageView draws from both). */
    @Published public private(set) var usage: (body: [String: Any], received: Date)?
    /** Why the last link ended, when it is something the reader must act on (pair again, update the host). */
    @Published public private(set) var problem: String?
    @Published public private(set) var welcomeCaps: Set<String> = []

    private var endpoint: Endpoint?
    private var current: Link3?
    private var running = false
    private var attempt = 0
    private var retry: DispatchWorkItem?
    private let queue = DispatchQueue(label: "gjetr.host")

    public init(device: DeviceInfo, caps: [String] = HostClient.defaultCaps, subs: Subs3 = Subs3()) {
        self.device = device
        self.caps = caps
        self.subs = subs
        self.terms = TermStreams()
        terms.port = self
    }

    /** What this shell asks for: no `calls` until calls are built (and no `park`). */
    public static let defaultCaps = ["alerts", "subs", "term", "usage", "session-markdown", "voice"]

    /** Another host (or none) after one before: the store was cleared. Called on the main thread. */
    public var onNewHost: (() -> Void)?

    /** Pairs with [endpoint] (or unpairs with nil): what was held belongs to the old host. */
    public func setEndpoint(_ e: Endpoint?) {
        queue.async {
            if self.endpoint == e { return }
            let had = self.endpoint != nil
            self.endpoint = e
            if had { self.subs.clear() }
            self.drop()
            // After the clear: whoever follows something subscribes again for the new host.
            if had { self.main { self.onNewHost?() } }
            self.attempt = 0
            if self.running { self.connect() }
        }
    }

    public func start() {
        queue.async {
            if self.running { return }
            self.running = true
            self.attempt = 0
            self.connect()
        }
    }

    public func stop() {
        queue.async {
            self.running = false
            self.retry?.cancel()
            self.drop()
            self.main { self.link = .down }
        }
    }

    /** Connects now, if it was waiting to retry (the app came back to the front, the network changed). */
    public func retryNow() {
        queue.async {
            guard self.running, self.current == nil else { return }
            self.retry?.cancel()
            self.attempt = 0
            self.connect()
        }
    }

    /** Closes the current link here, without waiting for its end: what was attached to it is gone too. */
    private func drop() {
        guard let l = current else { return }
        current = nil
        l.close()
        terms.linkLost()
    }

    private func main(_ f: @escaping () -> Void) {
        if Thread.isMainThread { f() } else { DispatchQueue.main.async(execute: f) }
    }

    private func connect() {
        retry?.cancel()
        guard running, let ep = endpoint else {
            main { self.link = .down }
            return
        }
        main { self.link = .connecting }
        let l = Link3(endpoint: ep, device: device, caps: caps, subs: subs)
        current = l
        l.onShell = { [weak self, weak l] m in
            guard let self, let l else { return }
            self.queue.async { if self.current === l { self.shell(m) } }
        }
        l.onTerm = { [weak self, weak l] frame in
            guard let self, let l else { return }
            self.queue.async { if self.current === l { self.terms.onFrame(frame) } }
        }
        l.onEnd = { [weak self, weak l] end in
            guard let self, let l else { return }
            self.queue.async { self.ended(l, end) }
        }
        l.start()
    }

    private func ended(_ l: Link3, _ end: LinkEnd) {
        guard current === l else { return }
        current = nil
        terms.linkLost()
        Self.log.info("link ended: \(String(describing: end), privacy: .public)")
        let problem: String? = switch end {
        case .notPaired: "The host does not know this device. Pair it again."
        case .hostTooOld: "The host does not speak protocol 3 yet. Update the host."
        case .closed(let code, _) where code == Close3.protocolError: "The host refused this app's messages (protocol error)."
        default: nil
        }
        main {
            self.link = .down
            if problem != nil { self.problem = problem }
        }
        guard running else { return }
        if end == .notPaired { return } // waits for a new pairing
        // Another link with this pairing took over (4030): retrying would take it back, and the two would
        // push each other off. Wait until this app comes to the front again (retryNow).
        if case .closed(let code, _) = end, code == Close3.replaced {
            main { self.problem = "Another device with this pairing connected. Open the app again to take over." }
            return
        }
        let delay = Self.retryDelays[min(attempt, Self.retryDelays.count - 1)]
        attempt += 1
        let work = DispatchWorkItem { [weak self] in self?.connect() }
        retry = work
        queue.asyncAfter(deadline: .now() + delay, execute: work)
    }

    // ---------- what the shell opens ----------

    private func shell(_ m: Control3) {
        let b = m.bodyObject
        switch m.t {
        case "welcome":
            attempt = 0
            let host = b["host"] as? [String: Any]
            let snapLines = (b["snapshot"] as? [String: Any])?["lines"] as? [[String: Any]] ?? []
            let caps = Set((b["caps"] as? [String]) ?? [])
            main {
                self.hostName = host?["name"] as? String
                self.hostVersion = host?["version"] as? String
                self.lines = snapLines
                self.welcomeCaps = caps
                self.problem = nil
                self.link = .up
            }
            terms.welcomed(termEnabled: caps.contains("term"))
        case "lines":
            let ls = b["lines"] as? [[String: Any]] ?? []
            main { self.lines = ls }
        case "host.settings":
            let tap = JSON.bool(b["requireTap"])
            let park = JSON.int(b["parkAfterSec"])
            main {
                if let tap { self.requireTap = tap }
                if let park { self.parkAfter = park }
            }
        case "usage":
            main { self.usage = (b, Date()) }
        case "term.attached", "term.closed":
            terms.onShell(m.t, b)
        case "error":
            if b["reqId"] is String { terms.onShell("error", b) }
            Self.log.info("host error: \(m.bodyText, privacy: .public)")
        default:
            break
        }
    }

    // ---------- sending ----------

    /** A shell message (`term.attach`, `ui.focus`, …) with its body; false while there is no link. */
    @discardableResult
    public func send(_ t: String, _ body: [String: Any]? = nil) -> Bool {
        guard let l = queue.sync(execute: { current }) else { return false }
        return l.put(["t": t], body.map { JSON.text($0) })
    }

    var linkUp: Bool { queue.sync { current != nil } && link == .up }
}

extension HostClient: TermStreams.Port {
    func termSend(_ t: String, _ body: [String: Any]) { _ = send(t, body) }

    func termBinary(_ frame: Data) {
        queue.async { self.current?.sendTerm(frame) }
    }

    func termWatch(_ addr: String, _ there: @escaping () -> Void) -> () -> Void {
        subs.watchTerm(addr) { info in if (info["live"] as? Bool) == true { there() } }
    }
}
