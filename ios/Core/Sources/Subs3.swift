// The shell's store of protocol 3 subscriptions (design 11, section 4; #27's choice (b)), ported from
// android/core Subs3.kt. Per subscription it keeps the last `sub.snap` and the `sub.patch`es after it as the
// text that came, never parsed, and replays them to a page that comes (or comes back) before handing it what
// arrives. The pages open the bodies; the shell only routes by `sub`, `epoch` and `rev`.
//
// - One subscription per what (its canonical text): a second page on the same session shares it.
// - The last page gone: `unsub` after [releaseSeconds]; a page back within it gets the store at once.
// - Past [maxPatches] patches, or patches longer than their snapshot, it asks for the whole again.
// - The link gone: the store stays, and the next hello names each subscription with its epoch and rev, so
//   the host answers only what changed meanwhile.
// - The pages' requests (`req`) go by rid; their answers (`rep`) come back to whoever asked.
//
// Not ported yet: SubsShelf (sessions kept on disk across a cold start, #35).
import Foundation

public final class Subs3 {
    public static let maxPatches = 200
    /** The host takes 8 sessions a link; the alert set is one more. */
    public static let maxHeld = 6
    public static let firstSub = 16

    /** What a page gets: a subscription's message, its body as the text that came. */
    public struct Message: Equatable {
        public let t: String
        public let epoch: String?
        public let rev: Int64?
        public let code: String?
        public let body: String

        public init(t: String, epoch: String?, rev: Int64?, code: String?, body: String) {
            self.t = t
            self.epoch = epoch
            self.rev = rev
            self.code = code
            self.body = body
        }
    }

    /** A page's request answered: `code` set when it failed (the body is then `{message}`). */
    public struct Rep: Equatable {
        public let code: String?
        public let body: String
        public init(code: String?, body: String) {
            self.code = code
            self.body = body
        }
    }

    /** Sends a control message on the link up now; false when there is none. */
    public typealias Port = (_ header: [String: Any], _ body: String?) -> Bool
    public typealias Listener = (Message) -> Void

    private final class Entry {
        let what: String
        let sub: Int
        var epoch: String?
        var rev: Int64?
        var snap: Message?
        var patches: [Message] = []
        var patchChars = 0
        var asked = false
        var idleSince = 0
        var listeners: [(id: Int, l: Listener)] = []
        var release: DispatchWorkItem?
        init(what: String, sub: Int) {
            self.what = what
            self.sub = sub
        }
    }

    private final class Watch {
        var listeners: [(id: Int, l: ([String: Any]) -> Void)] = []
        var last: [String: Any]?
    }

    private final class PortBox {
        let send: Port
        init(_ send: @escaping Port) { self.send = send }
    }

    private let lock = NSRecursiveLock()
    private var byWhat: [String: Entry] = [:]
    private var bySub: [Int: Entry] = [:]
    private var pending: [String: (Rep) -> Void] = [:]
    private var watches: [String: Watch] = [:]
    private var nextSub = Subs3.firstSub
    private var nextRid = 0
    private var nextListener = 0
    private var idleCount = 0
    private var port: PortBox?
    private let releaseSeconds: Double
    private let timers = DispatchQueue(label: "gjetr.subs3.timers")

    public init(releaseSeconds: Double = 30) {
        self.releaseSeconds = releaseSeconds
    }

    private func locked<T>(_ f: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return f()
    }

    /**
     * Follows [what] (the canonical text of a `sub` body) for [l]: what the store holds now goes to it first.
     * Returns the release; the subscription ends [releaseSeconds] after its last listener goes.
     */
    public func subscribe(_ what: String, _ l: @escaping Listener) -> () -> Void {
        let id: Int = locked {
            var e = byWhat[what]
            if e == nil {
                let idle = byWhat.values.filter { $0.listeners.isEmpty }.sorted { $0.idleSince < $1.idleSince }
                for old in idle.prefix(max(0, byWhat.count + 1 - Subs3.maxHeld)) { drop(old) }
                let n = Entry(what: what, sub: nextSub)
                nextSub += 1
                byWhat[what] = n
                bySub[n.sub] = n
                sendSub(n)
                e = n
            }
            let entry = e!
            entry.release?.cancel()
            entry.release = nil
            nextListener += 1
            entry.listeners.append((nextListener, l))
            if !entry.asked {
                if let s = entry.snap { l(s) }
                entry.patches.forEach(l)
            }
            return nextListener
        }
        return { [weak self] in self?.release(what, id) }
    }

    private func release(_ what: String, _ id: Int) {
        locked {
            guard let e = byWhat[what] else { return }
            let before = e.listeners.count
            e.listeners.removeAll { $0.id == id }
            if e.listeners.count == before || !e.listeners.isEmpty { return }
            idleCount += 1
            e.idleSince = idleCount
            let work = DispatchWorkItem { [weak self, weak e] in
                guard let self, let e else { return }
                self.locked {
                    if !e.listeners.isEmpty || self.byWhat[what] !== e { return }
                    self.drop(e)
                }
            }
            e.release = work
            timers.asyncAfter(deadline: .now() + releaseSeconds, execute: work)
        }
    }

    /** Follows the facts of the terminal at [addr] (`term.watch`); the last ones go to [l] first. */
    public func watchTerm(_ addr: String, _ l: @escaping ([String: Any]) -> Void) -> () -> Void {
        let id: Int = locked {
            let w: Watch
            if let have = watches[addr] {
                w = have
            } else {
                w = Watch()
                watches[addr] = w
                _ = port?.send(["t": "term.watch"], JSON.text(["addr": addr, "on": true]))
            }
            nextListener += 1
            w.listeners.append((nextListener, l))
            if let last = w.last { l(last) }
            return nextListener
        }
        return { [weak self] in
            guard let self else { return }
            self.locked {
                guard let w = self.watches[addr] else { return }
                let before = w.listeners.count
                w.listeners.removeAll { $0.id == id }
                if w.listeners.count < before && w.listeners.isEmpty {
                    self.watches.removeValue(forKey: addr)
                    _ = self.port?.send(["t": "term.watch"], JSON.text(["addr": addr, "on": false]))
                }
            }
        }
    }

    /** Ends [e] here and on the host. Under the lock. */
    private func drop(_ e: Entry) {
        e.release?.cancel()
        byWhat.removeValue(forKey: e.what)
        bySub.removeValue(forKey: e.sub)
        _ = port?.send(["t": "unsub", "sub": e.sub], nil)
    }

    /** Another host (a new pairing): what was held belongs to the old one. */
    public func clear() {
        locked {
            byWhat.values.forEach { $0.release?.cancel() }
            byWhat.removeAll()
            bySub.removeAll()
            watches.values.forEach { $0.last = nil }
        }
    }

    /** The subscriptions held now, by what. */
    public var held: Set<String> { locked { Set(byWhat.keys) } }

    /** A page's request (a `req` body); the answer, or `link-lost` / `timeout`. */
    public func request(_ body: String, timeout: Double = 20) async -> Rep {
        await withCheckedContinuation { (cont: CheckedContinuation<Rep, Never>) in
            var done = false
            let once: (Rep) -> Void = { rep in
                self.locked {
                    if done { return }
                    done = true
                    cont.resume(returning: rep)
                }
            }
            let rid: String? = locked {
                nextRid += 1
                let rid = "s\(nextRid)"
                pending[rid] = once
                guard let p = port, p.send(["t": "req", "rid": rid], body) else {
                    pending.removeValue(forKey: rid)
                    return nil
                }
                return rid
            }
            guard let rid else {
                once(Rep(code: "link-lost", body: #"{"message":"The host is not connected."}"#))
                return
            }
            timers.asyncAfter(deadline: .now() + timeout) { [weak self] in
                let waiting = self?.locked { self?.pending.removeValue(forKey: rid) }
                if waiting != nil { once(Rep(code: "timeout", body: #"{"message":"The host did not answer."}"#)) }
            }
        }
    }

    // ---------- the link's side ----------

    /**
     * A link is up: [hello] sends its hello with the subscriptions held (each with the epoch and rev it holds),
     * and when it went, what is subscribed after it goes on [p]. Returns an id to detach with.
     */
    @discardableResult
    public func attach(_ p: @escaping Port, hello: ([[String: Any]]) -> Bool) -> AnyObject? {
        locked {
            for e in byWhat.values where e.listeners.isEmpty {
                e.release?.cancel()
                byWhat.removeValue(forKey: e.what)
                bySub.removeValue(forKey: e.sub)
            }
            let held: [[String: Any]] = byWhat.values.sorted { $0.sub < $1.sub }.map { e in
                var m: [String: Any] = ["sub": e.sub, "what": JSON.parse(e.what) ?? [:]]
                if !e.asked {
                    if let epoch = e.epoch { m["epoch"] = epoch }
                    if let rev = e.rev { m["rev"] = rev }
                }
                return m
            }
            guard hello(held) else { return nil }
            let box = PortBox(p)
            port = box
            for addr in watches.keys { _ = p(["t": "term.watch"], JSON.text(["addr": addr, "on": true])) }
            return box
        }
    }

    /** [token]'s link is gone: the store stays; requests in flight fail. */
    public func detach(_ token: AnyObject?) {
        let failed: [(Rep) -> Void] = locked {
            guard let token, port === token else { return [] }
            port = nil
            let f = Array(pending.values)
            pending.removeAll()
            return f
        }
        failed.forEach { $0(Rep(code: "link-lost", body: #"{"message":"Lost the host."}"#)) }
    }

    /** True when the message was the store's. [from]: the link's token; a link that already ended is ignored. */
    @discardableResult
    public func onControl(_ m: Control3, from token: AnyObject? = nil) -> Bool {
        lock.lock()
        if let token, port !== token {
            lock.unlock()
            return true
        }
        switch m.t {
        case "term.info":
            let info = m.bodyObject
            guard let addr = info["addr"] as? String, let w = watches[addr] else {
                lock.unlock()
                return true
            }
            w.last = info
            let ls = w.listeners
            lock.unlock()
            ls.forEach { $0.l(info) }
            return true
        case "rep":
            guard let rid = m.rid, let answer = pending.removeValue(forKey: rid) else {
                lock.unlock()
                return false
            }
            lock.unlock()
            answer(Rep(code: m.code, body: m.bodyText))
            return true
        case "sub.snap", "sub.patch", "sub.end":
            defer { lock.unlock() }
            guard let sub = m.sub else { return false }
            guard let e = bySub[sub] else { return sub >= Subs3.firstSub }
            let msg = Message(t: m.t, epoch: m.epoch, rev: m.rev, code: m.code, body: m.bodyText)
            switch m.t {
            case "sub.snap":
                e.asked = false
                e.epoch = msg.epoch
                e.rev = msg.rev
                e.snap = msg
                e.patches.removeAll()
                e.patchChars = 0
            case "sub.patch":
                if e.asked { return true }
                if e.snap == nil || msg.epoch != e.epoch || msg.rev != (e.rev ?? -1) + 1 {
                    sendSub(e)
                    return true
                }
                e.rev = msg.rev
                e.patches.append(msg)
                e.patchChars += msg.body.utf16.count
            default:
                byWhat.removeValue(forKey: e.what)
                bySub.removeValue(forKey: e.sub)
            }
            e.listeners.forEach { $0.l(msg) }
            if m.t == "sub.patch", e.patches.count > Subs3.maxPatches || e.patchChars > (e.snap?.body.utf16.count ?? 0) {
                sendSub(e)
            }
            return true
        default:
            lock.unlock()
            return false
        }
    }

    /** Asks for [e]'s whole (`sub` without epoch and rev); patches wait for it. */
    private func sendSub(_ e: Entry) {
        e.asked = true
        _ = port?.send(["t": "sub", "sub": e.sub], e.what)
    }
}
