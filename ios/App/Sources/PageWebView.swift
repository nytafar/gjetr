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

    static func session(addr: String, theme: ResolvedTheme, scale: Int) -> URL {
        var c = URLComponents(string: base + "native.html")!
        c.queryItems = [
            .init(name: "embed", value: "1"), .init(name: "live", value: "1"),
            .init(name: "scale", value: String(scale)), .init(name: "addr", value: addr),
        ] + theme.query.map { URLQueryItem(name: $0.0, value: $0.1) }
        return c.url!
    }

    static func shell(_ page: String) -> URL { URL(string: base + "\(page).html?embed=1&live=1")! }

    static func isOwn(_ url: URL?) -> Bool { url?.scheme == scheme && url?.host == host }

    static let webRoot: URL? = Bundle.main.resourceURL?.appendingPathComponent("Web")
}

/** Answers `gjetr://app/<path>` from the bundled pages, and `/gjetr-image/…` from [images]; 404 for anything else. */
final class PageSchemeHandler: NSObject, WKURLSchemeHandler {
    static let types: [String: String] = [
        "html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "svg": "image/svg+xml",
        "json": "application/json", "woff2": "font/woff2", "woff": "font/woff", "png": "image/png", "wasm": "application/wasm",
    ]

    /** Where the page's image URLs are answered from (the session page's, ADR-0018); nil answers them 404. */
    private let images: HostImages?
    /** The image requests still waited for: WebKit throws at an answer to one it has stopped. */
    private var waiting = Set<ObjectIdentifier>()

    init(images: HostImages? = nil) { self.images = images }

    private func image(_ path: String, _ url: URL, _ task: WKURLSchemeTask) {
        guard let images, task.request.httpMethod ?? "GET" == "GET", let ref = ImageRef(encodedPath: path) else { return fail(task, 404) }
        let id = ObjectIdentifier(task)
        waiting.insert(id)
        Task { @MainActor in
            let image = await images.get(ref)
            // [task] is held by this closure, so its id is not another's.
            guard self.waiting.remove(id) != nil else { return }
            guard let image else { return self.fail(task, 404) }
            let headers = ["Content-Type": image.mediaType, "Content-Length": String(image.bytes.count), "Cache-Control": "max-age=86400, immutable", "X-Content-Type-Options": "nosniff"]
            task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(image.bytes)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, Pages.isOwn(url), let root = Pages.webRoot else {
            return fail(task, 404)
        }
        if let encoded = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath, encoded.hasPrefix(ImageRef.prefix) {
            return image(encoded, url, task)
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(root.standardizedFileURL.path + "/"), let data = try? Data(contentsOf: file) else {
            return fail(task, 404)
        }
        let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let headers = ["Content-Type": type + (type.hasPrefix("text/") ? "; charset=utf-8" : ""), "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { waiting.remove(ObjectIdentifier(task)) }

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
class PageHost: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
    static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "page")

    let name: String
    let webView: WKWebView
    private var url: URL
    /** Whether the microphone may be granted now (not during a call). */
    static var microphoneAllowed = true
    /** Errors the page logged (tests read them). */
    private(set) var consoleErrors: [String] = []
    /** When the page first committed: WebKit's content process is up and the document is arriving (tests read it). */
    private(set) var committedAt: Date?
    private let createdAt = Date()

    /** What the page posts on the bridge. */
    var onMessage: ((String) -> Void)?

    #if targetEnvironment(macCatalyst)
    private static let platform = "mac"
    #else
    private static let platform = "ios"
    #endif
    static let bridgeScript = """
    (() => {
      // For what a pointer wants smaller than a finger (ui.css, data-platform='mac').
      document.documentElement.dataset.platform = '\(platform)';
      const h = window.webkit && window.webkit.messageHandlers;
      if (!h || !h.gjetrBridge) return;
      window.gjetrBridge = { postMessage(s) { h.gjetrBridge.postMessage(String(s)); }, onmessage: null };
      const log = h.gjetrConsole;
      const text = (a) => a.map((x) => { if (typeof x === 'string') return x; if (x instanceof Error) return x.stack || String(x); try { return JSON.stringify(x); } catch { return String(x); } }).join(' ');
      for (const k of ['log', 'info', 'warn', 'error']) {
        const o = console[k].bind(console);
        console[k] = (...a) => { try { log.postMessage(k + ': ' + text(a)); } catch {} o(...a); };
      }
      // App pages, not documents: no zoom, so iOS does not zoom in on a focused box with a small font.
      const noZoom = () => {
        const m = document.querySelector('meta[name=viewport]');
        if (m && !/maximum-scale/.test(m.content)) m.content += ', maximum-scale=1, user-scalable=no';
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', noZoom); else noZoom();
      addEventListener('error', (e) => log.postMessage('error: ' + e.message + ' at ' + e.filename + ':' + e.lineno));
      addEventListener('unhandledrejection', (e) => log.postMessage('error: unhandled ' + (e.reason && (e.reason.stack || e.reason))));
    })();
    """

    /**
     * The session page lays itself out in the viewport (100dvh) and scrolls inside: the document itself never
     * scrolls. With the keyboard up the frame already shrinks to the keyboard's top, so WebKit's own scroll to
     * reveal the focused box would move the page a second time (seen on the iPhone: a blank page). Pinned here.
     */
    private let pinsDocument: Bool

    init(name: String, url: URL, background: UIColor, pinsDocument: Bool = false, images: HostImages? = nil) {
        self.name = name
        self.pinsDocument = pinsDocument
        self.url = url
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PageSchemeHandler(images: images), forURLScheme: Pages.scheme)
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
        if pinsDocument { webView.scrollView.delegate = self }
        // These scroll inside, not as documents: on a Mac with a mouse an empty bar would stand beside them.
        if pinsDocument || Side(rawValue: name) != nil {
            webView.scrollView.showsVerticalScrollIndicator = false
            webView.scrollView.showsHorizontalScrollIndicator = false
        }
        FormBar.hide(in: webView)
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

    /** Whether this page has the keyboard. */
    var hasFocus: Bool { webView.isFirstResponder || webView.scrollView.subviews.contains { $0.isFirstResponder } }

    /** The keyboard goes to this page; false while it is not in a window. */
    func takeFocus() -> Bool {
        guard webView.window != nil else { return false }
        return hasFocus || webView.becomeFirstResponder()
    }

    /** Runs [js] in the page and returns its value (tests and the unattended runs). */
    func eval(_ js: String) async throws -> Any? {
        try await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if pinsDocument, scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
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
        // Only a link the reader tapped (or one opening a new window) goes to Safari; a frame or a script's
        // navigation is just refused.
        guard action.navigationType == .linkActivated || action.targetFrame == nil else { return }
        guard let target = action.request.url, ["http", "https"].contains(target.scheme ?? "") else { return }
        #if targetEnvironment(macCatalyst)
        UIApplication.shared.open(target)
        #else
        let safari = SFSafariViewController(url: target)
        topController()?.present(safari, animated: true)
        #endif
    }

    /** The web content process died (memory, a crash): only this page goes; load it again, and it says ready. */
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Self.log.error("\(self.name, privacy: .public): web content process gone after \(self.since, privacy: .public), reloading")
        webView.load(URLRequest(url: url))
    }

    /** Seconds since this page was made, for the log (how long WebKit took to get here). */
    private var since: String { String(format: "%.1f s", Date().timeIntervalSince(createdAt)) }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        Self.log.info("\(self.name, privacy: .public): load started after \(self.since, privacy: .public)")
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        Self.log.info("\(self.name, privacy: .public): committed after \(self.since, privacy: .public)")
        if committedAt == nil { committedAt = Date() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Self.log.info("\(self.name, privacy: .public): loaded after \(self.since, privacy: .public)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        Self.log.error("\(self.name, privacy: .public): load failed before commit after \(self.since, privacy: .public): \(error.localizedDescription, privacy: .public)")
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

/**
 * WebKit's form bar (previous, next, done) over the keyboard: the pages have their own controls, and the bar
 * covers the prompt box's line. Hidden by giving the web view's content view a subclass whose
 * `inputAccessoryView` is nil (the way Capacitor's keyboard plugin and others do it).
 */
enum FormBar {
    private static var made: AnyClass?

    static func hide(in webView: WKWebView) {
        guard let content = webView.scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }) else { return }
        if made == nil {
            let base: AnyClass = type(of: content)
            let name = "\(base)_GjetrNoFormBar"
            if let existing = NSClassFromString(name) {
                made = existing
            } else if let sub = objc_allocateClassPair(base, name, 0) {
                let block: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
                let sel = #selector(getter: UIResponder.inputAccessoryView)
                if let m = class_getInstanceMethod(UIView.self, sel) {
                    class_addMethod(sub, sel, imp_implementationWithBlock(block), method_getTypeEncoding(m))
                }
                objc_registerClassPair(sub)
                made = sub
            }
        }
        if let made { object_setClass(content, made) }
    }
}
