// The app's state: the pairing, the link, the pages, what is in the middle, and the frame's picks. One per
// app, on the main thread.
import Combine
import GjetrCore
import os
import Security
import SwiftUI
import UIKit

/** The token lives in the Keychain; the rest of the endpoint with it, so one read gives the pairing. */
@MainActor
enum Pairing {
    private static let service = "dev.kaupang.gjetr.endpoint"
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "pairing")

    #if GJETR_TOKEN_FILE && targetEnvironment(macCatalyst)
    // A Mac build without a provisioning profile (scripts/mac.sh --share) has no Keychain: the pairing is a file
    // only its user can read, ~/.config/gjetr/pairing.
    private static var file: URL { MacFiles.dir.appendingPathComponent("pairing") }

    static func load() -> String? {
        guard let s = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    static func save(_ endpoint: String?) {
        guard let endpoint else {
            unlink(file.path)
            return
        }
        try? FileManager.default.createDirectory(at: MacFiles.dir, withIntermediateDirectories: true)
        // Made with 0600 and moved into place, so the token is never in a file others can read.
        let tmp = file.path + ".\(ProcessInfo.processInfo.processIdentifier)"
        unlink(tmp)
        let fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard fd >= 0 else { return log.error("The pairing could not be written (\(errno))") }
        let bytes = Array(endpoint.utf8)
        let wrote = write(fd, bytes, bytes.count)
        close(fd)
        if wrote != bytes.count || rename(tmp, file.path) != 0 {
            log.error("The pairing could not be written (\(errno))")
            unlink(tmp)
        }
    }
    #else
    static func load() -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecReturnData as String: true]
        var out: CFTypeRef?
        if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data { return String(decoding: d, as: UTF8.self) }
        return UserDefaults.standard.string(forKey: "pairing.fallback")
    }

    static func save(_ endpoint: String?) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(q as CFDictionary)
        UserDefaults.standard.removeObject(forKey: "pairing.fallback")
        guard let endpoint else { return }
        var add = q
        add[kSecValueData as String] = Data(endpoint.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        if status != errSecSuccess {
            // An unsigned simulator build has no Keychain entitlement (-34018): keep it in the defaults there.
            // On a device the token never goes to the defaults.
            #if targetEnvironment(simulator)
            log.error("Keychain refused the pairing (\(status)); kept in the app's defaults (simulator)")
            UserDefaults.standard.set(endpoint, forKey: "pairing.fallback")
            #else
            log.error("Keychain refused the pairing (\(status))")
            #endif
        }
    }
    #endif
}

/** What is in the middle: an agent's terminal (by address), or a line the host sends without a terminal. */
enum Center: Equatable {
    case terminal(addr: String)
    case line(id: String)

    var key: String {
        switch self {
        case .terminal(let a): "term:\(a)"
        case .line(let id): "line:\(id)"
        }
    }

    static func of(key: String) -> Center? {
        if key.hasPrefix("term:") { return .terminal(addr: String(key.dropFirst(5))) }
        if key.hasPrefix("line:") {
            let id = String(key.dropFirst(5))
            // A session line is its terminal (`hc:<addr>`).
            if id.hasPrefix("hc:") { return .terminal(addr: String(id.dropFirst(3))) }
            return .line(id: id)
        }
        return nil
    }
}

@MainActor
final class AppModel: ObservableObject {
    static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "app")
    let client: HostClient
    #if targetEnvironment(macCatalyst)
    let prefs = ShellPrefs(file: MacFiles.settings, tables: AppModel.tables)
    /** The shortcuts (keys.json); the menus follow it. */
    @Published var keys = MacFiles.keyMap()
    /** What Allow and Deny would answer: the request of the agent in the middle. */
    @Published var decidable: (addr: String, requestId: String)?
    var focusTask: Task<Void, Never>?
    /** Held while the app runs: hidden or behind others, the Mac does not slow the link down (App Nap). */
    private let awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "The link to the Gjetr host")
    #else
    let prefs = ShellPrefs(tables: AppModel.tables)
    #endif

    @Published var endpoint: String?
    @Published var center: Center? {
        didSet { DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.split.update() } }
    }
    /** The split keyboard's gap, told to the session page in the middle. */
    let split = KeyboardSplit()
    /** Per terminal, the terminal rather than the session view. */
    @Published var showTerminal: [String: Bool] = [:]
    @Published var frame = FramePrefs()
    /** A docked panel's seam being dragged: the side and the width it would have. */
    @Published var dragging: (side: Side, width: DragWidth)?
    /** The sessions whose image viewer is open. A finger at the image's edge is then the image's, not the seam's. */
    @Published private var viewers = Set<String>()
    var viewerOpen: Bool {
        if case .terminal(let addr)? = center { return viewers.contains(addr) && !terminalShown(addr) }
        return false
    }
    /** The window is wider than tall: the panels' widths are kept for each orientation. */
    private(set) var landscape = true
    /** The panel sliding over the middle now, if any. */
    @Published var overlay: Side?
    @Published var settingsOpen = false {
        didSet {
            #if targetEnvironment(macCatalyst)
            if oldValue, !settingsOpen { focusMiddle() }
            #endif
        }
    }
    /** The sheet shows the usage page (design 10) in place of the settings: from the gauge, or from the settings. */
    @Published private(set) var usageShown = false
    private var usageFromSettings = false

    func openSettings() {
        usageShown = false
        settingsOpen = true
    }

    private func openUsage() {
        usageFromSettings = settingsOpen
        usageShown = true
        settingsOpen = true
    }

    /** The page in the sheet. */
    var sheetPage: ShellPage { usageShown ? usagePage : settingsPage }

    @Published var pairingOpen = false
    /** An endpoint from a `gjetr://pair` link, shown in the pairing view to confirm (a link never pairs alone). */
    @Published var pairDraft: String?
    @Published var prefsTick = 0
    /** The facts of the terminal in the middle (term.info). */
    @Published var termInfo: [String: Any] = [:]
    @Published var systemDark = false

    private var pages: [String: SessionPage] = [:]
    private var pageOrder: [String] = []
    private(set) var workspacePage: ShellPage!
    private(set) var agentsPage: ShellPage!
    private(set) var settingsPage: ShellPage!
    private var usageMade: ShellPage?
    /** Made the first time it is opened: each page is a process of its own. */
    private var usagePage: ShellPage {
        if let usageMade { return usageMade }
        let p = ShellPage(page: "usage", client: client, background: background)
        wire(p)
        usageMade = p
        return p
    }
    private var shellPages: [ShellPage] { [workspacePage, agentsPage, settingsPage] + (usageMade.map { [$0] } ?? []) }
    private var bag = Set<AnyCancellable>()
    private var unwatch: (() -> Void)?
    private var ageTimer: Timer?
    let alerts: Alerts

    var version: String { (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0" }

    init() {
        let name = UIDevice.current.name
        client = HostClient(device: DeviceInfo(kind: "phone", name: name, appName: "gjetr-ios", appVersion: (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0"))
        alerts = Alerts(client: client)
        AppModelRef.client = client
        systemDark = UITraitCollection.current.userInterfaceStyle == .dark
        frame = Self.loadFrame()
        let bg = background
        workspacePage = ShellPage(page: "workspace", client: client, background: bg)
        agentsPage = ShellPage(page: "agents", client: client, background: bg)
        settingsPage = ShellPage(page: "settings", client: client, background: bg)
        shellPages.forEach(wire)

        #if DEBUG
        #if !targetEnvironment(macCatalyst)
        KeyboardLog.start()
        #endif
        #endif
        split.page = { [weak self] in
            guard let self, case .terminal(let addr)? = self.center, !self.terminalShown(addr) else { return nil }
            return self.pages[addr]?.host
        }
        // Unattended runs: an endpoint in the launch arguments (`-GjetrEndpoint ws://…#token`) pairs.
        if let e = UserDefaults.standard.string(forKey: "GjetrEndpoint"), Endpoint.parseOrNil(e) != nil, e != Pairing.load() {
            Pairing.save(e)
        }
        endpoint = Pairing.load()
        #if DEBUG && targetEnvironment(macCatalyst)
        // A run without a signed build has no Keychain: the endpoint comes in the environment and is not kept.
        if let e = ProcessInfo.processInfo.environment["GJETR_ENDPOINT"], !e.isEmpty { endpoint = e }
        #endif
        client.setEndpoint(endpoint.flatMap(Endpoint.parseOrNil))
        if let key = UserDefaults.standard.string(forKey: "GjetrOpen") ?? UserDefaults.standard.string(forKey: "center") {
            center = Center.of(key: key)
        }

        client.objectWillChange.sink { [weak self] _ in DispatchQueue.main.async { self?.pushWorld() } }.store(in: &bag)
        $center.dropFirst().sink { [weak self] c in DispatchQueue.main.async { self?.centerChanged(c) } }.store(in: &bag)
        ageTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in Task { @MainActor in self?.pushWorld() } }
        centerChanged(center)
        alerts.wants = { [weak self] kind in
            guard let self else { return true }
            return self.prefs.bool("notify") && self.prefs.bool(kind)
        }
        // Nothing for the agent in the middle while the app is in front, unless the settings ask for it.
        alerts.onScreen = { [weak self] in
            #if targetEnvironment(macCatalyst)
            guard UIApplication.shared.applicationState == .active else { return nil }
            #endif
            guard let self, self.inFront, !self.prefs.bool("onScreen"), case .terminal(let a)? = self.center else { return nil }
            return a
        }
        // The settings page says when the system blocks them: again when that changes.
        alerts.onAllowed = { [weak self] in self?.prefsChanged() }
        #if targetEnvironment(macCatalyst)
        // Back from System Settings: a Mac window stays "active" while another app is in front, so the scene says nothing.
        NotificationCenter.default.addObserver(forName: Notification.Name("NSApplicationDidBecomeActiveNotification"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.alerts.refreshPermission() }
        }
        #endif
        alerts.onOpen = { [weak self] addr in self?.center = .terminal(addr: addr) }
        // A new pairing: the alerts follow the new host, and the panels load again for it.
        client.onNewHost = { [weak self] in
            guard let self else { return }
            self.alerts.restart()
            self.shellPages.forEach { $0.reload() }
        }
        #if targetEnvironment(macCatalyst)
        alerts.onDecidable = { [weak self] in self?.decidableChanged() }
        client.$hostName.combineLatest(client.$link).sink { [weak self] name, link in
            guard link == .up else { return }
            MacFiles.saveHost(self?.endpoint.flatMap(Endpoint.parseOrNil), name: name)
        }.store(in: &bag)
        followFiles()
        // From the start, whether a window shows or not (opened hidden, or behind the lock screen).
        client.start()
        #endif
        alerts.start()
        #if DEBUG
        debugStart()
        #if targetEnvironment(macCatalyst)
        MacDriver.start(self)
        #endif
        #endif
    }

    #if DEBUG
    /**
     * Unattended runs: `-GjetrStart claude:<cwd>:<name>` starts an agent of the run's own through the same
     * `term.start` the New agent page sends, and opens it once the host answers.
     */
    /** `-GjetrDump YES`: the middle page's text and state in the log every 5 s (unattended runs). */
    private func debugDump() {
        guard UserDefaults.standard.bool(forKey: "GjetrDump") else { return }
        Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, case .terminal(let addr)? = self.center, let p = self.pages[addr] else { return }
                let v = try? await p.host.eval("const d = document.documentElement.dataset; const det = document.querySelector('details'); if (det) det.open = true; return JSON.stringify({ready: d.ready, error: d.error, text: document.body.innerText.slice(0, 1500)})")
                Self.log.error("dump \(addr, privacy: .public): \(String(describing: v), privacy: .public)")
            }
        }
    }

    /**
     * `-GjetrPrompt 'text'`: types a prompt into the middle page's own prompt box and presses its Send, once the
     * page is drawn (the same path as a reader's tap).
     */
    private func debugPrompt() {
        guard let text = UserDefaults.standard.string(forKey: "GjetrPrompt") else { return }
        Task { @MainActor in
            for _ in 0..<60 {
                try? await Task.sleep(for: .seconds(1))
                guard case .terminal(let addr)? = center, let p = pages[addr] else { continue }
                let js = """
                const box = document.querySelector('textarea.herdr-native-prompt-input');
                const send = document.querySelector('.herdr-native-prompt-send');
                if (!box || !send || document.documentElement.dataset.ready !== '1') return false;
                if (!document.querySelector('.herdr-native-turn, .herdr-native-empty') && !/No turns|Claude Code|Codex/.test(document.body.innerText)) return false;
                await new Promise((r) => setTimeout(r, 2000));
                box.focus(); box.value = t; box.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 300));
                send.click();
                return true;
                """
                if let ok = try? await p.host.webView.callAsyncJavaScript(js, arguments: ["t": text], in: nil, contentWorld: .page) as? Bool, ok {
                    Self.log.error("debug prompt sent")
                    // `-GjetrLeave <s>`: leave the agent after that long, so its alerts are not held back as on screen.
                    let leave = UserDefaults.standard.double(forKey: "GjetrLeave")
                    if leave > 0 {
                        try? await Task.sleep(for: .seconds(leave))
                        self.center = nil
                        Self.log.error("debug left the agent")
                    }
                    return
                }
            }
        }
    }

    /** `-GjetrFocus YES`: focuses the middle page's prompt box (the keyboard comes up), for a screenshot. */
    private func debugFocus() {
        guard UserDefaults.standard.bool(forKey: "GjetrFocus") else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(6))
            guard case .terminal(let addr)? = center, let p = pages[addr] else { return }
            _ = try? await p.host.eval("document.querySelector('textarea.herdr-native-prompt-input')?.focus(); return true")
        }
    }

    /** `-GjetrKill <addr>`: kills (and removes) the run's own test agent through term.stop. Never someone else's. */
    private func debugKill() {
        guard let addr = UserDefaults.standard.string(forKey: "GjetrKill") else { return }
        Task { @MainActor in
            while client.link != .up { try? await Task.sleep(for: .milliseconds(300)) }
            let rep = await client.subs.request(JSON.text(["t": "term.stop", "addr": addr, "how": "kill"]), timeout: 20)
            Self.log.error("debug kill \(addr, privacy: .public): \(rep.code ?? "ok", privacy: .public) \(rep.body, privacy: .public)")
        }
    }

    private func debugStart() {
        debugDump()
        debugKill()
        debugFocus()
        debugPrompt()
        guard let spec = UserDefaults.standard.string(forKey: "GjetrStart") else { return }
        let parts = spec.split(separator: ":", maxSplits: 2).map(String.init)
        guard parts.count == 3 else { return }
        Task { @MainActor in
            while client.link != .up { try? await Task.sleep(for: .milliseconds(300)) }
            let body = JSON.text(["t": "term.start", "agent": parts[0], "cwd": parts[1], "name": parts[2]])
            let rep = await client.subs.request(body, timeout: 35)
            Self.log.info("debug start: \(rep.code ?? "ok", privacy: .public) \(rep.body, privacy: .public)")
            if let addr = (JSON.parse(rep.body) as? [String: Any])?["addr"] as? String { center = .terminal(addr: addr) }
        }
    }
    #endif

    /** The theme tables from the bundle (scripts/gen-themes.mjs). */
    static let tables: ThemeTables = Pages.webRoot
        .flatMap { try? Data(contentsOf: $0.appendingPathComponent("themes.json")) }
        .flatMap { ThemeTables(json: $0) } ?? .fallback

    var resolved: ResolvedTheme {
        ResolvedTheme.resolve(prefs, systemDark: systemDark, tablet: UIDevice.current.userInterfaceIdiom != .phone, tables: Self.tables)
    }
    /** The page's surface in the theme that applies (`--gj-surface`), behind the bars so the edges match. */
    var background: UIColor {
        let r = resolved
        return Self.tables.colors(r.theme, dark: r.dark, oled: r.oled)?["surface"].flatMap(UIColor.init(hex:))
            ?? (r.dark ? UIColor(red: 0x18 / 255, green: 0x19 / 255, blue: 0x1c / 255, alpha: 1) : UIColor(red: 0xf8 / 255, green: 0xf7 / 255, blue: 0xf3 / 255, alpha: 1))
    }
    var dark: Bool { resolved.dark }
    /** A colour role of the theme that applies (`text`, `text-muted`, `border` …). */
    func color(_ role: String) -> UIColor? {
        let r = resolved
        return Self.tables.colors(r.theme, dark: r.dark, oled: r.oled)?[role].flatMap(UIColor.init(hex:))
    }
    /** The corners of the shape that applies, in points: `pill` or `box`, a capsule in the round shape only. */
    func corner(_ of: String) -> CGFloat { CGFloat(Self.tables.roundEnds[resolved.shape]?[of] ?? 10) }
    var termPalette: TerminalPalette? { TerminalPalette.of(prefs, shown: resolved, tables: Self.tables) }
    /** The terminal's colours follow the theme: the app's one Ghostty controller is reconfigured when they change. */
    func themeTerminal() { Ghostty.apply(termPalette) }

    // ---------- pairing ----------

    func pair(_ text: String) -> String? {
        guard let e = Endpoint.parseOrNil(text) else { return "That is not an endpoint: it looks like ws://100.x.y.z:7421/v1#token." }
        guard e.scheme == "ws" || e.scheme == "wss" else { return "Only ws:// and wss:// endpoints." }
        Pairing.save(text.trimmingCharacters(in: .whitespacesAndNewlines))
        guard let kept = Pairing.load() else { return "The pairing could not be kept on this device." }
        endpoint = kept
        center = nil
        pages.values.forEach { $0.stop() }
        pages.removeAll()
        pageOrder.removeAll()
        client.setEndpoint(e)
        pairingOpen = false
        return nil
    }

    func unpair() {
        Pairing.save(nil)
        endpoint = nil
        center = nil
        client.setEndpoint(nil)
        #if targetEnvironment(macCatalyst)
        MacFiles.saveHost(nil, name: nil)
        #endif
    }

    // ---------- the pages ----------

    /** The sessions' images (ADR-0018), kept across pages. An image may be a megabyte over a slow link. */
    private lazy var images = HostImages { [weak client] ref in
        guard let rep = await client?.subs.request(ref.request, timeout: 15), rep.code == nil else { return nil }
        return HostImage(answer: rep.body)
    }

    func sessionPage(_ addr: String) -> SessionPage {
        if let p = pages[addr] {
            pageOrder.removeAll { $0 == addr }
            pageOrder.append(addr)
            return p
        }
        drawn = (resolved, prefs.int("scale"))
        let p = SessionPage(addr: addr, client: client, images: images, theme: resolved, scale: prefs.int("scale"), background: background)
        p.onViewer = { [weak self] open in
            guard let self, self.viewers.contains(addr) != open else { return }
            if open { self.viewers.insert(addr) } else { self.viewers.remove(addr) }
        }
        p.onTerminal = { [weak self] in self?.showTerminal[addr] = true }
        p.onReady = { [weak self] in
            self?.split.forget()
            self?.split.update()
        }
        pages[addr] = p
        pageOrder.append(addr)
        // At most four sessions open at once (each page is its own web content process).
        while pageOrder.count > 4 {
            let old = pageOrder.removeFirst()
            pages.removeValue(forKey: old)?.stop()
            if viewers.contains(old) { DispatchQueue.main.async { self.viewers.remove(old) } }
        }
        return p
    }

    private func centerChanged(_ c: Center?) {
        unwatch?()
        unwatch = nil
        termInfo = [:]
        if let c { UserDefaults.standard.set(c.key, forKey: "center") }
        if case .terminal(let addr)? = c {
            unwatch = client.subs.watchTerm(addr) { [weak self] info in
                DispatchQueue.main.async {
                    guard let self, case .terminal(let a)? = self.center, a == addr else { return }
                    if let next = ShellCodec.movedTo(from: addr, info) {
                        self.showTerminal[next] = self.showTerminal[addr]
                        self.center = .terminal(addr: next)
                        return
                    }
                    #if targetEnvironment(macCatalyst)
                    let was = self.terminalShown(addr)
                    self.termInfo = info
                    // The session came (or went) while the terminal (or the session) had the keyboard: it follows.
                    if self.overlay == nil, !self.settingsOpen {
                        if self.terminalShown(addr) != was { self.focusMiddle() } else { self.followPrompt(addr) }
                    }
                    #else
                    self.termInfo = info
                    #endif
                    self.pages[addr]?.term(attention: info["attention"] as? String, link: self.client.link == .up, name: info["name"] as? String)
                }
            }
        }
        overlay = nil
        #if targetEnvironment(macCatalyst)
        decidableChanged()
        if c != nil { focusMiddle() }
        #endif
        pushWorld()
    }

    #if targetEnvironment(macCatalyst)
    private func decidableChanged() {
        if case .terminal(let addr)? = center, let id = alerts.decidable[addr] { decidable = (addr, id) } else { decidable = nil }
    }
    #endif

    /** Whether the middle shows the terminal for [addr] (the reader's pick, else the session view when the host offers one). */
    func terminalShown(_ addr: String) -> Bool {
        if let pick = showTerminal[addr] { return pick }
        if termInfo["addr"] as? String == addr {
            if termInfo["session"] == nil || termInfo["session"] is NSNull { return true }
            let agent = (termInfo["agent"] as? String) ?? ""
            let pick = agent.contains("codex") ? prefs.string("viewCodex") : prefs.string("viewClaude")
            return pick == "terminal"
        }
        return false
    }

    // ---------- the shell pages ----------

    func world() -> String {
        ShellCodec.world(link: client.link, host: client.hostName, current: center?.key, lines: client.lines, now: Int64(Date().timeIntervalSince1970 * 1000), usage: client.usage.map { UsageView.of($0.body, host: client.hostName, received: $0.received) })
    }

    func prefsMessage() -> String {
        prefs.message(theme: resolved, version: version, canNotify: alerts.allowed, requireTap: client.requireTap, parkAfter: client.parkAfter, hostVersion: client.hostVersion, termKeys: TerminalHost.hasKeyBar)
    }

    func layout(width: CGFloat) -> FrameLayout {
        var f = frame
        if let d = dragging { f = f.withWidth(d.side, d.width.width) }
        return FrameLayout.of(windowWidth: Int(width), prefs: f)
    }

    private(set) var lastWidth: CGFloat = 1000
    func widthChanged(_ w: CGFloat, height h: CGFloat) {
        let wide = w > h
        #if !targetEnvironment(macCatalyst) // a Mac's window has one width for each panel, whatever its shape
        if wide != landscape {
            landscape = wide
            frame = Self.loadWidths(frame, landscape: wide)
        }
        #endif
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.split.update() }
        if abs(w - lastWidth) < 1 { return }
        lastWidth = w
        pushPanels()
    }

    // ---------- resizing a docked panel ----------

    /** The split keyboard's halves on an iPad (measured on the 10.2-inch: 266 pt on the left, 288 on the right),
     *  as snaps, so a panel can end where the keyboard does and the middle is the gap between them. */
    func keyboardSnap(_ side: Side) -> [Int] {
        UIDevice.current.userInterfaceIdiom == .pad ? [side == .workspace ? 266 : 288] : []
    }

    func drag(_ side: Side, to width: Double, windowWidth: CGFloat) {
        let max = FrameLayout.of(windowWidth: Int(windowWidth), prefs: frame).maxDockWidth(windowWidth: Int(windowWidth), side)
        let d = DragWidth.of(width, extra: keyboardSnap(side), max: max)
        if d.snapped, dragging?.width.snapped != true || dragging?.width.width != d.width {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
        dragging = (side, d)
    }

    func dragEnd() {
        guard let d = dragging else { return }
        dragging = nil
        frame = frame.withWidth(d.side, d.width.width)
        saveFrame()
        pushPanels()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.split.update() }
    }

    func panelMessage(_ page: String) -> String? {
        guard let side = Side(rawValue: page) else { return nil }
        return ShellCodec.panel(pin: layout(width: lastWidth).pinOffer(side))
    }

    private func wire(_ p: ShellPage) {
        p.current = { [weak self, weak p] in
            guard let self, let p else { return [:] }
            var m = ["world": self.world(), "prefs": self.prefsMessage()]
            if let panel = self.panelMessage(p.page) { m["panel"] = panel }
            return m
        }
        p.onMessage = { [weak self, weak p] m in
            guard let self, let p else { return }
            self.shell(m, from: p.page)
        }
    }

    func pushWorld() {
        let w = world()
        let p = prefsMessage()
        for page in shellPages {
            page.send("world", w)
            page.send("prefs", p)
        }
        if case .terminal(let addr)? = center, let page = pages[addr] {
            page.term(attention: termInfo["attention"] as? String, link: client.link == .up, name: termInfo["name"] as? String)
        }
    }

    func pushPanels() {
        for page in [workspacePage!, agentsPage!] {
            if let m = panelMessage(page.page) { page.send("panel", m) }
        }
    }

    private func shell(_ m: ShellMessage, from page: String) {
        switch m {
        case .open(let key):
            if let c = Center.of(key: key) { center = c }
            // On the Mac the panels are beside the settings: a pick in one is for the middle, which they lie over.
            settingsOpen = false
        case .set(let name, let value):
            set(name, value)
        case .go(let to):
            switch to {
            #if targetEnvironment(macCatalyst)
            // The gear is in sight while they are open.
            case "settings" where settingsOpen && !usageShown: settingsOpen = false
            #endif
            case "settings": openSettings()
            case "usage": openUsage()
            case "back" where page == "usage":
                if usageFromSettings { usageShown = false } else { settingsOpen = false }
            case "back" where page != "settings":
                // Escape in a panel: out of it, to the middle.
                #if targetEnvironment(macCatalyst)
                focusMiddle()
                #else
                overlay = nil
                #endif
            case "back": settingsOpen = false
            case "pair": settingsOpen = false; pairingOpen = true
            case "androidNotifications": alerts.openSettings()
            default: Self.log.info("go \(to, privacy: .public): not on iOS")
            }
        case .pin:
            guard let side = Side(rawValue: page) else { return }
            frame = layout(width: lastWidth).pin(frame, side)
            saveFrame()
            if !layout(width: lastWidth).place(side).isDocked { overlay = nil }
            pushPanels()
        case .depth(let d):
            settingsDepth = d
        case .call:
            Self.log.info("call: calls are not in this version")
        default:
            break
        }
    }

    func set(_ name: String, _ value: String?) {
        if prefs.set(name, value) { prefsChanged() }
    }

    /** What the session pages were last loaded with. */
    private var drawn: (theme: ResolvedTheme, scale: Int)?

    /** The settings are others than before: the pages hear it, and what is drawn by them is drawn again. */
    func prefsChanged() {
        prefsTick += 1
        pushWorld()
        redrawPages()
        themeTerminal()
        keepAwake()
    }

    private func redrawPages() {
        let now = (theme: resolved, scale: prefs.int("scale"))
        if let d = drawn, d.theme == now.theme, d.scale == now.scale { return }
        drawn = now
        pages.values.forEach { $0.reload(theme: now.theme, scale: now.scale) }
    }

    var settingsDepth = 0

    func backInSettings() -> Bool {
        if settingsDepth > 0 {
            settingsPage.event(ShellCodec.back())
            return true
        }
        return false
    }

    func togglePanel(_ side: Side, width: CGFloat) {
        let l = layout(width: width)
        if l.place(side).isDocked { return }
        overlay = overlay == side ? nil : side
    }

    // ---------- the frame's picks ----------

    private static func loadFrame() -> FramePrefs {
        #if targetEnvironment(macCatalyst)
        return MacFiles.loadFrame()
        #else
        let d = UserDefaults.standard
        var f = FramePrefs()
        if d.object(forKey: "frame.dockWorkspace") != nil { f.dockWorkspace = d.bool(forKey: "frame.dockWorkspace") }
        if d.object(forKey: "frame.dockAgents") != nil { f.dockAgents = d.bool(forKey: "frame.dockAgents") }
        if let last = d.string(forKey: "frame.last").flatMap(Side.init(rawValue:)) { f.last = last }
        return loadWidths(f, landscape: true)
        #endif
    }

    private static func widthKey(_ s: Side, landscape: Bool) -> String { "frame.width.\(s.rawValue).\(landscape ? "landscape" : "portrait")" }

    /** [f] with the widths kept for that orientation (the defaults where none is). */
    private static func loadWidths(_ f: FramePrefs, landscape: Bool) -> FramePrefs {
        var f = f
        let def = FramePrefs()
        for s in Side.allCases {
            let w = UserDefaults.standard.integer(forKey: widthKey(s, landscape: landscape))
            f = f.withWidth(s, w >= FrameLimits.minPanel && w <= FrameLimits.maxPanel ? w : def.width(s))
        }
        return f
    }

    private func saveFrame() {
        #if targetEnvironment(macCatalyst)
        MacFiles.saveFrame(frame)
        #else
        let d = UserDefaults.standard
        d.set(frame.dockWorkspace, forKey: "frame.dockWorkspace")
        d.set(frame.dockAgents, forKey: "frame.dockAgents")
        d.set(frame.last.rawValue, forKey: "frame.last")
        for s in Side.allCases { d.set(frame.width(s), forKey: Self.widthKey(s, landscape: landscape)) }
        #endif
    }

    // ---------- the scene ----------

    /** The app is in front (scene active). */
    private(set) var inFront = true

    /** The screen stays on while the app is open: never, while charging, or always (`keepAwake`). */
    func keepAwake() {
        #if !targetEnvironment(macCatalyst) // the Mac's own Energy settings say when it sleeps
        let device = UIDevice.current
        device.isBatteryMonitoringEnabled = true
        let charging = device.batteryState == .charging || device.batteryState == .full
        let on = switch prefs.string("keepAwake") {
        case "on": true
        case "charging": charging
        default: false
        }
        UIApplication.shared.isIdleTimerDisabled = on
        #endif
    }
    private var batteryWatch: NSObjectProtocol?

    func active(_ yes: Bool) {
        inFront = yes
        if yes {
            keepAwake()
            if batteryWatch == nil {
                batteryWatch = NotificationCenter.default.addObserver(forName: UIDevice.batteryStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.keepAwake() }
                }
            }
        }
        if yes {
            client.start()
            client.retryNow()
            alerts.refreshPermission()
        } else {
            // On a Mac a hidden, minimised or closed window is no reason to leave the host: only quitting is.
            #if !targetEnvironment(macCatalyst)
            client.stop()
            #endif
        }
    }

    func traitsChanged(dark: Bool) {
        if dark == systemDark { return }
        systemDark = dark
        pushWorld()
        redrawPages()
        themeTerminal()
    }
}

extension UIColor {
    /** `#rrggbb` or `#rrggbbaa`. */
    convenience init?(hex: String) {
        var h = hex
        if h.hasPrefix("#") { h.removeFirst() }
        guard h.count == 6 || h.count == 8, let v = UInt64(h, radix: 16) else { return nil }
        let a = h.count == 8 ? CGFloat(v & 0xff) / 255 : 1
        let rgb = h.count == 8 ? v >> 8 : v
        self.init(red: CGFloat((rgb >> 16) & 0xff) / 255, green: CGFloat((rgb >> 8) & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: a)
    }
}

#if DEBUG
/** What iOS says about the keyboard, to Documents/keyboard.log (`devicectl device copy from`): for laying out
 *  around the split keyboard, which only the device shows. */
@MainActor
enum KeyboardLog {
    private static var watches: [NSObjectProtocol] = []
    static func start() {
        let names: [(Notification.Name, String)] = [
            (UIResponder.keyboardWillShowNotification, "willShow"), (UIResponder.keyboardDidShowNotification, "didShow"),
            (UIResponder.keyboardWillHideNotification, "willHide"), (UIResponder.keyboardDidHideNotification, "didHide"),
            (UIResponder.keyboardWillChangeFrameNotification, "willChange"), (UIResponder.keyboardDidChangeFrameNotification, "didChange"),
        ]
        for (n, word) in names {
            watches.append(NotificationCenter.default.addObserver(forName: n, object: nil, queue: .main) { note in
                let i = note.userInfo ?? [:]
                let end = (i[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect).map { NSCoder.string(for: $0) } ?? "-"
                let begin = (i[UIResponder.keyboardFrameBeginUserInfoKey] as? CGRect).map { NSCoder.string(for: $0) } ?? "-"
                let local = i[UIResponder.keyboardIsLocalUserInfoKey] as? Bool
                MainActor.assumeIsolated { write("\(word) end=\(end) begin=\(begin) local=\(String(describing: local))") }
            })
        }
        write("start")
    }

    static func write(_ line: String) {
        let screen = UIScreen.main.bounds.size
        let text = "\(Date().timeIntervalSince1970) screen=\(Int(screen.width))x\(Int(screen.height)) \(line)\n"
        guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let url = dir.appendingPathComponent("keyboard.log")
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile()
            h.write(Data(text.utf8))
            try? h.close()
        } else {
            try? Data(text.utf8).write(to: url)
        }
    }
}
#endif
