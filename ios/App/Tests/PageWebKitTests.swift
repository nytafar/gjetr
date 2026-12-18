// The bundled pages in WebKit, fed through the app's bridge from the shared fixtures, as apps/ui/live.mjs does
// in Chromium: the session page draws a host snapshot (fixtures/protocol3), the agents panel draws the world
// and the workspace (fixtures/bridge/shell), and neither logs an error.
import GjetrCore
import WebKit
import XCTest
@testable import Gjetr

@MainActor
final class PageWebKitTests: XCTestCase {
    private var window: UIWindow!

    private func fixtures(_ path: String) throws -> Any {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("fixtures/\(path)"))
        return try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }

    /** A page in a visible window (WebKit pauses pages that do not show), with what it posts collected. */
    private func load(_ host: PageHost, posted: @escaping (String) -> Void) {
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        let vc = UIViewController()
        window.rootViewController = vc
        window.makeKeyAndVisible()
        host.webView.frame = vc.view.bounds
        vc.view.addSubview(host.webView)
        host.onMessage = posted
    }

    private func waitFor(_ what: String, timeout: Double = 15, _ check: () async -> Bool) async {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if await check() { return }
            try? await Task.sleep(for: .milliseconds(200))
        }
        XCTFail("timed out: \(what)")
    }

    private func text(_ host: PageHost) async -> String {
        (try? await host.eval("return document.body.innerText")) as? String ?? ""
    }

    func testTheSessionPageDrawsAHostSnapshot() async throws {
        let host = PageHost(name: "test.session", url: Pages.session(addr: "t7", theme: ResolvedTheme.resolve(ShellPrefs(store: UserDefaults(suiteName: "t.\(UUID())")!), systemDark: true, tablet: false, tables: AppModel.tables), scale: 100), background: .black, pinsDocument: true)
        var posted: [String] = []
        load(host) { posted.append($0) }
        await waitFor("ready") { posted.contains { $0.contains(#""t":"ready""#) } }
        let snap = try fixtures("protocol3/valid/host.sub.snap.session.json") as! [String: Any]
        let header = snap["header"] as! [String: Any]
        let m = Subs3.Message(t: "sub.snap", epoch: header["epoch"] as? String, rev: JSON.int64(header["rev"]), code: nil, body: JSON.text(snap["body"]))
        host.post(SessionCodec.term(attention: "idle", link: true, name: "t7"))
        host.post(SessionCodec.state("live"))
        host.post(SessionCodec.sub(m))
        await waitFor("the session drawn") {
            let t = await self.text(host)
            return t.contains("Fix the parser") || t.contains("2.1.318")
        }
        let ready = try await host.eval("return document.documentElement.dataset.ready ?? null") as? String
        XCTAssertEqual(ready, "1")
        XCTAssertEqual(host.consoleErrors, [], "the page logged errors")
    }

    func testTheAgentsPanelDrawsTheWorldAndTheWorkspace() async throws {
        let host = PageHost(name: "test.agents", url: Pages.shell("agents"), background: .black)
        var posted: [String] = []
        load(host) { posted.append($0) }
        await waitFor("ready") { posted.contains { $0.contains(#""t":"ready""#) } }
        host.post(JSON.text(try fixtures("bridge/shell/app.prefs.json")))
        host.post(JSON.text(try fixtures("bridge/shell/app.world.base.json")))
        let ws = try fixtures("protocol3/valid/host.sub.snap.workspace.json") as! [String: Any]
        let h = ws["header"] as! [String: Any]
        host.post(SessionCodec.sub(Subs3.Message(t: "sub.snap", epoch: h["epoch"] as? String, rev: JSON.int64(h["rev"]), code: nil, body: JSON.text(ws["body"]))))
        await waitFor("the Chief of Staff listed") { await self.text(host).contains("Chief of Staff") }
        XCTAssertEqual(host.consoleErrors, [], "the page logged errors")
    }
}
