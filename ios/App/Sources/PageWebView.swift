// The WKWebView every bundled page runs in (design 07): the session view, the side panels and settings.
// The pages come from the app bundle through a scheme of our own (`gjetr://app/…`, a secure context, so the
// microphone works); nothing else loads inside it, and a link anywhere else opens in Safari. The bridge
// (`window.gjetrBridge`) is put in at document start for our own pages only, as android HybridWebView.kt and
// its web message listener do.
import GjetrCore
import os
import SafariServices
import UIKit
import WebKit

enum Pages {
    static let scheme = "gjetr"
    static let host = "app"
    static let base = "\(scheme)://\(host)/"

    static func session(addr: String, theme: String, scale: Int) -> URL {
        var c = URLComponents(string: base + "native.html")!
        c.queryItems = [
            .init(name: "embed", value: "1"), .init(name: "live", value: "1"),
            .init(name: "theme", value: theme), .init(name: "scale", value: String(scale)),
            .init(name: "addr", value: addr),
        ]
        return c.url!
    }

    static func shell(_ page: String) -> URL { URL(string: base + "\(page).html?embed=1&live=1")! }

    static func isOwn(_ url: URL?) -> Bool { url?.scheme == scheme && url?.host == host }

    static let webRoot: URL? = Bundle.main.resourceURL?.appendingPathComponent("Web")
}

/** Answers `gjetr://app/<path>` from the bundled pages; 404 for anything else. */
final class PageSchemeHandler: NSObject, WKURLSchemeHandler {
    static let types: [String: String] = [
        "html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "svg": "image/svg+xml",
        "json": "application/json", "woff2": "font/woff2", "woff": "font/woff", "png": "image/png", "wasm": "application/wasm",
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, Pages.isOwn(url), let root = Pages.webRoot else {
            return fail(task, 404)
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            return fail(task, 404)
        }
        let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let headers = ["Content-Type": type + (type.hasPrefix("text/") ? "; charset=utf-8" : ""), "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func fail(_ task: WKURLSchemeTask, _ status: Int) {
        let response = HTTPURLResponse(url: task.request.url ?? URL(string: Pages.base)!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!
        task.didReceive(response)
        task.didFinish()
    }
}

/** The handler WKUserContentController holds strongly, pointing back weakly so the page can go. */
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

/** One page in a WKWebView, with the bridge. Main thread only. */
class PageHost: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "page")
    private static let handler = PageSchemeHandler()

    let name: String
    let webView: WKWebView
    private var url: URL
    /** Whether the microphone may be granted now (not during a call). */
    static var microphoneAllowed = true
    /** Errors the page logged (tests read them). */
    private(set) var consoleErrors: [String] = []

    /** What the page posts on the bridge. */
    var onMessage: ((String) -> Void)?

    static let bridgeScript = """
    (() => {
      const h = window.webkit && window.webkit.messageHandlers;
      if (!h || !h.gjetrBridge) return;
      window.gjetrBridge = { postMessage(s) { h.gjetrBridge.postMessage(String(s)); }, onmessage: null };
      const log = h.gjetrConsole;
      const text = (a) => a.map((x) => { if (typeof x === 'string') return x; if (x instanceof Error) return x.stack || String(x); try { return JSON.stringify(x); } catch { return String(x); } }).join(' ');
      for (const k of ['log', 'info', 'warn', 'error']) {
        const o = console[k].bind(console);
        console[k] = (...a) => { try { log.postMessage(k + ': ' + text(a)); } catch {} o(...a); };
      }
      addEventListener('error', (e) => log.postMessage('error: ' + e.message + ' at ' + e.filename + ':' + e.lineno));
      addEventListener('unhandledrejection', (e) => log.postMessage('error: unhandled ' + (e.reason && (e.reason.stack || e.reason))));
    })();
    """

    init(name: String, url: URL, background: UIColor) {
        self.name = name
        self.url = url
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(Self.handler, forURLScheme: Pages.scheme)
        // Reading an answer aloud when its turn ends (design 12) starts audio without a tap.
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsInlineMediaPlayback = true
        config.websiteDataStore = .default()
        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = content
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        let weak = WeakHandler(self)
        content.add(weak, name: "gjetrBridge")
        content.add(weak, name: "gjetrConsole")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.allowsLinkPreview = false
        #if DEBUG
        webView.isInspectable = true
        #endif
        webView.accessibilityIdentifier = "page.\(name)"
        webView.load(URLRequest(url: url))
    }

    func load(_ newURL: URL) {
        url = newURL
        webView.load(URLRequest(url: newURL))
    }

    /** A message to the page, on its bridge (as JavaScriptReplyProxy.postMessage on Android). */
    func post(_ text: String) {
        webView.callAsyncJavaScript(
            "const b = window.gjetrBridge; if (b && b.onmessage) b.onmessage({ data: m });",
            arguments: ["m": text], in: nil, in: .page
        ) { _ in }
    }

    /** Runs [js] in the page and returns its value (tests and the unattended runs). */
    func eval(_ js: String) async throws -> Any? {
        try await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
    }

    // ---------- WKScriptMessageHandler ----------

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        // Only our own pages, top frame.
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == Pages.scheme, let text = m.body as? String else { return }
        if m.name == "gjetrConsole" {
            if text.hasPrefix("error:") {
                consoleErrors.append(text)
                Self.log.error("\(self.name, privacy: .public) \(text, privacy: .public)")
            } else {
                Self.log.info("\(self.name, privacy: .public) \(text, privacy: .public)")
            }
            return
        }
        onMessage?(text)
    }

    // ---------- WKNavigationDelegate ----------

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if Pages.isOwn(action.request.url) || action.request.url?.scheme == "about" { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        guard let target = action.request.url, ["http", "https"].contains(target.scheme ?? "") else { return }
        let safari = SFSafariViewController(url: target)
        topController()?.present(safari, animated: true)
    }

    /** The web content process died (memory, a crash): only this page goes; load it again, and it says ready. */
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Self.log.error("\(self.name, privacy: .public): web content process gone, reloading")
        webView.load(URLRequest(url: url))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Self.log.error("\(self.name, privacy: .public): load failed \(error.localizedDescription, privacy: .public)")
    }

    // ---------- WKUIDelegate: the microphone for dictation (PageMicrophone.kt) ----------

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let ours = origin.protocol == Pages.scheme && frame.isMainFrame
        decisionHandler(ours && type == .microphone && Self.microphoneAllowed ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        guard let top = topController() else { return completionHandler() }
        top.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        guard let top = topController() else { return completionHandler(false) }
        top.present(alert, animated: true)
    }

    private func topController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
        while let p = top?.presentedViewController { top = p }
        return top
    }
}
