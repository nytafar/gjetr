// One shell page (design 07, F3a): the agents panel, the workspace panel or the settings page, on the shell
// bridge (android shell/ShellPageBridge.kt). The page talks first (`ready`); the app then sends the world and the
// prefs, and again whenever either changes, plus the panel (#10) for a page in a panel. The page follows the
// workspace itself through the shell's store.
import Foundation
import GjetrCore
import UIKit

final class ShellPage {
    let page: String
    let host: PageHost
    private weak var client: HostClient?
    private var ready = false

    /** Loads the page again (a new host): it says ready again and gets everything anew. */
    func reload() {
        ready = false
        last.removeAll()
        host.load(Pages.shell(page))
    }
    private var last: [String: String] = [:]
    private var release: (() -> Void)?
    /** Everything else the page says (open, set, go, pin, depth, call, voice). */
    var onMessage: ((ShellMessage) -> Void)?
    /** The current world, prefs and panel when the page says ready. */
    var current: (() -> [String: String])?

    init(page: String, client: HostClient, background: UIColor) {
        self.page = page
        self.client = client
        host = PageHost(name: page, url: Pages.shell(page), background: background)
        host.onMessage = { [weak self] in self?.receive($0) }
    }

    /** A state message (`world`, `prefs`, `panel`): sent when it differs from the last one of its kind. */
    func send(_ kind: String, _ message: String) {
        guard ready, last[kind] != message else { return }
        last[kind] = message
        host.post(message)
    }

    /** An event (`back`): sent each time. */
    func event(_ message: String) {
        if ready { host.post(message) }
    }

    private func follow() {
        guard let client else { return }
        release?()
        release = client.subs.subscribe(SessionCodec.whatWorkspace) { [weak self] m in
            DispatchQueue.main.async { if let self, self.ready { self.host.post(SessionCodec.sub(m)) } }
        }
    }

    private func receive(_ text: String) {
        guard let m = ShellCodec.decode(text) else { return }
        switch m {
        case .ready:
            ready = true
            last.removeAll()
            for (k, v) in current?() ?? [:] { send(k, v) }
            follow()
        case .resync:
            follow()
        case .req(let id, let body, let t):
            Task { @MainActor in self.host.post(await self.answer(id: id, body: body, t: t)) }
        default:
            onMessage?(m)
        }
    }

    private func answer(id: String, body: String, t: String) async -> String {
        guard let client else { return SessionCodec.error(id: id, code: "link-lost", message: "The host is not connected.") }
        if ShellCodec.appRequests.contains(t) {
            guard page == "settings" else { return SessionCodec.error(id: id, code: "unsupported", message: "A shell page cannot ask for \(t).") }
            return SessionCodec.reply(id: id, await appRequest(client, t: t, body: body))
        }
        guard ShellCodec.requests.contains(t) else { return SessionCodec.error(id: id, code: "unsupported", message: "A shell page cannot ask for \(t).") }
        return SessionCodec.reply(id: id, await client.subs.request(body, timeout: t == "term.start" ? 35 : 20))
    }

    /**
     * What the settings page asks that the app makes itself: the host's settings go as the shell's own
     * `host.setting` (the host answers with `host.settings`, which comes back in the prefs). Claude's hook check
     * (`claude.hook`) needs v1's request-and-answer, which this shell has no client for yet.
     */
    private func appRequest(_ client: HostClient, t: String, body: String) async -> Subs3.Rep {
        guard t == "host.setting" else {
            return Subs3.Rep(code: "unsupported", body: #"{"message":"Checking Claude's hook is not in the iPad app yet."}"#)
        }
        var o = (JSON.parse(body) as? [String: Any]) ?? [:]
        o.removeValue(forKey: "t")
        o["reqId"] = "ios-\(UUID().uuidString.prefix(8))"
        return client.send("host.setting", o)
            ? Subs3.Rep(code: nil, body: "{}")
            : Subs3.Rep(code: "link-lost", body: #"{"message":"The host is not connected."}"#)
    }
}
