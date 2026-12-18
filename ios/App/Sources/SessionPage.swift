// The native view on one agent's session (`native.html?live=1&addr=…`), on the bridge of
// android SessionBridge3.kt: the page reads the session itself; the app subscribes to it in the shell's store,
// passes on each subscription message as the host sent it, and sends the page's requests (`req`) as they are,
// handing back the host's answer. The phase the page shows comes from the headers alone.
import Foundation
import GjetrCore
import UIKit

final class SessionPage {
    /** The page is (again) ready: what the shell sets on it from outside goes again (KeyboardSplit). */
    var onReady: (() -> Void)?
    let addr: String
    let host: PageHost
    private weak var client: HostClient?
    private var ready = false
    private var lastState = SessionCodec.state("opening")
    private var lastTerm: String?
    private var release: (() -> Void)?
    /** The dictations this page started on the host and has not finished or cancelled. */
    private var takes = Set<String>()
    /** The page's image viewer opened or closed (ADR-0018). */
    var onViewer: ((Bool) -> Void)?
    /** "Open in terminal" from the page. */
    var onTerminal: (() -> Void)?

    init(addr: String, client: HostClient, images: HostImages, theme: ResolvedTheme, scale: Int, background: UIColor) {
        self.addr = addr
        self.client = client
        host = PageHost(name: "session:\(addr)", url: Pages.session(addr: addr, theme: theme, scale: scale), background: background, pinsDocument: true, images: images)
        host.onMessage = { [weak self] in self?.receive($0) }
    }

    /** The terminal's facts (attention, link, name), sent when they change. */
    func term(attention: String?, link: Bool, name: String?) {
        let m = SessionCodec.term(attention: attention, link: link, name: name)
        if m == lastTerm { return }
        lastTerm = m
        if ready { host.post(m) }
    }

    /** Another agent's turn just ended (read aloud when every agent is). */
    func finished(addr other: String, name: String) {
        if ready && other != addr { host.post(SessionCodec.finished(addr: other, name: name)) }
    }

    func reload(theme: ResolvedTheme, scale: Int) {
        ready = false
        host.load(Pages.session(addr: addr, theme: theme, scale: scale))
    }

    func stop() {
        let open = takes
        takes.removeAll()
        if let client, !open.isEmpty {
            Task {
                for take in open { _ = await client.subs.request(JSON.text(["t": "voice.take.cancel", "take": take]), timeout: 5) }
            }
        }
        release?()
        release = nil
        ready = false
    }

    private func follow() {
        guard let client else { return }
        release?()
        lastState = SessionCodec.state("opening")
        host.post(lastState)
        release = client.subs.subscribe(SessionCodec.what(addr: addr)) { [weak self] m in
            DispatchQueue.main.async {
                guard let self, self.ready else { return }
                if let p = SessionCodec.phase(m), p != self.lastState {
                    self.lastState = p
                    self.host.post(p)
                }
                self.host.post(SessionCodec.sub(m))
            }
        }
    }

    private func receive(_ text: String) {
        guard let (t, o) = SessionCodec.decode(text) else { return }
        PageHost.log.info("\(self.addr, privacy: .public) page: \(text.prefix(200), privacy: .private)")
        switch t {
        case "ready", "resync":
            ready = true
            // A new page has no viewer open, whatever the last one had.
            if t == "ready" { onViewer?(false) }
            onReady?()
            if let term = lastTerm { host.post(term) }
            follow()
        case "req":
            guard let id = o["id"] as? String else { return }
            guard let body = o["body"] as? [String: Any] else { return host.post(SessionCodec.error(id: id, code: "bad-message", message: "A request without a body.")) }
            Task { @MainActor in self.host.post(await self.request(id: id, body: body)) }
        case "http":
            guard let id = o["id"] as? String, let body = o["body"] as? [String: Any] else { return }
            Task { @MainActor in
                do {
                    let answer = try await PageHttp.call(body)
                    self.host.post(#"{"v":1,"t":"reply","id":\#(JSON.quote(id)),"ok":true,"body":\#(answer)}"#)
                } catch let e as PageHttp.Refused {
                    self.host.post(SessionCodec.error(id: id, code: "refused", message: e.message))
                } catch {
                    self.host.post(SessionCodec.error(id: id, code: "unreachable", message: error.localizedDescription))
                }
            }
        case "overlay":
            onViewer?(o["open"] as? Bool == true)
        case "terminal":
            onTerminal?()
        case "markdown":
            // The Markdown reader (MarkdownDocument.kt) is not in this version.
            break
        default:
            if let id = o["id"] as? String { host.post(SessionCodec.error(id: id, code: "unsupported", message: "Not over protocol 3.")) }
        }
    }

    private func request(id: String, body: [String: Any]) async -> String {
        guard let client else { return SessionCodec.error(id: id, code: "link-lost", message: "The host is not connected.") }
        let t = body["t"] as? String
        if let take = body["take"] as? String {
            if t == "voice.take.start" { takes.insert(take) }
            if t == "voice.take.finish" || t == "voice.take.cancel" { takes.remove(take) }
        }
        // A dictation's finish waits for Claude to write the take out: the page sets the wait; this is the ceiling.
        let timeout: Double = t == "voice.take.finish" ? 25 * 60 : 20
        let rep = await client.subs.request(JSON.text(body), timeout: timeout)
        PageHost.log.info("\(self.addr, privacy: .public) req \(t ?? "?", privacy: .public): \(rep.code ?? "ok", privacy: .public) \(rep.body.prefix(300), privacy: .private)")
        return SessionCodec.reply(id: id, rep)
    }
}
