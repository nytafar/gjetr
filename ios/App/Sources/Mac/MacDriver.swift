// Unattended runs on the Mac (Debug builds): `-GjetrScript <file>` plays a list of steps inside the app and
// writes what it saw beside it. Keys are made from key codes with the keyboard layout that is on, and given to
// the app's own event queue: the menus, UIKit, WebKit and the terminal get them as they get a typed key, and
// nothing outside this app is touched, so it needs no Accessibility permission.
#if DEBUG && targetEnvironment(macCatalyst)
import CoreGraphics
import GjetrCore
import UIKit
import UserNotifications

@MainActor
final class MacDriver {
    private let model: AppModel
    private let steps: [[String: Any]]
    private let out: URL
    private var log: [String] = []

    static func start(_ model: AppModel) {
        guard let path = UserDefaults.standard.string(forKey: "GjetrScript"),
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)), let steps = JSON.parse(data) as? [[String: Any]] else { return }
        let d = MacDriver(model, steps, URL(fileURLWithPath: path).deletingLastPathComponent())
        Task { @MainActor in await d.run() }
    }

    private init(_ model: AppModel, _ steps: [[String: Any]], _ out: URL) {
        self.model = model
        self.steps = steps
        self.out = out
    }

    private func note(_ s: String) {
        log.append(s)
        try? (log.joined(separator: "\n") + "\n").write(to: out.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
    }

    private func run() async {
        if let e = ProcessInfo.processInfo.environment["GJETR_PAIR"], !e.isEmpty { note("pair: \(model.pair(e) ?? "ok, kept in the Keychain")") }
        while model.client.link != .up { try? await Task.sleep(for: .milliseconds(200)) }
        // The clipboard is the user's: back as it was at the end.
        let clipboard = UIPasteboard.general.items
        defer { if steps.contains(where: { $0["do"] as? String == "copy" }) { UIPasteboard.general.items = clipboard } }
        for s in steps {
            viewing = s["view"] as? Bool == true
            if stopped { break }
            let what = s["do"] as? String ?? ""
            switch what {
            case "wait": try? await Task.sleep(for: .milliseconds(JSON.int(s["ms"]) ?? 500))
            case "until": await until(s)
            case "views": views()
            case "chrome": chrome(s["name"] as? String ?? "chrome")
            case "notifications": await notifications(s)
            // ⌘. cannot be played: AppKit reads that event again, and one made here has not what it reads. Its action can.
            case "perform": if mayPost(), let a = KeyAction(rawValue: s["action"] as? String ?? "") { model.perform(a) }
            case "key": await key(s["key"] as? String ?? "", repeats: JSON.int(s["repeats"]) ?? 0, hold: JSON.int(s["hold"]) ?? 0)
            case "type": for c in (s["text"] as? String ?? "") { await type(c) }
            case "open": model.center = Center.of(key: s["key"] as? String ?? "")
            case "shot": shot(s["name"] as? String ?? "shot")
            case "focus": note("focus \(s["is"] as? String ?? ""): \(await focus())")
            case "eval": note("eval: \(await eval(s["page"] as? String ?? "session", s["js"] as? String ?? ""))")
            case "pasteboard": note("pasteboard: \(UIPasteboard.general.string ?? "nil")")
            case "copy": UIPasteboard.general.string = s["text"] as? String
            case "state": note("state: center=\(model.center?.key ?? "-") terminal=\(model.showTerminal) overlay=\(model.overlay?.rawValue ?? "-") settings=\(model.settingsOpen) scale=\(model.prefs.int("scale")) theme=\(model.resolved.theme) link=\(model.client.link.rawValue) active=\(UIApplication.shared.applicationState.rawValue) decidable=\(model.decidable?.requestId ?? "-")")
            case "window": window(s["act"] as? String ?? "")
            case "resize": resize(s["frame"] as? [Double] ?? [])
            case "request":
                let rep = await model.client.subs.request(JSON.text(s["body"]), timeout: 35)
                note("request: \(rep.code ?? "ok") \(rep.body)")
                if s["open"] as? Bool == true, let a = (JSON.parse(rep.body) as? [String: Any])?["addr"] as? String { only.insert(a); model.center = .terminal(addr: a) }
            default: note("no step \(what)")
            }
        }
        note("done")
    }

    // ---------- what is there ----------

    private func responder(_ v: UIView) -> UIView? {
        if v.isFirstResponder { return v }
        for s in v.subviews { if let r = responder(s) { return r } }
        return nil
    }

    /** The scene's, and a sheet's: on the Mac that is a window of its own which the scene does not list. */
    private var windows: [UIWindow] {
        let all = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return all + all.compactMap { $0.rootViewController?.presentedViewController?.viewIfLoaded?.window }.filter { !all.contains($0) }
    }

    private func focus() async -> String {
        guard let r = windows.reversed().compactMap({ responder($0) }).first else { return "nothing (key windows: \(windows.filter(\.isKeyWindow).count))" }
        var v: UIView? = r
        while let x = v, x.accessibilityIdentifier == nil { v = x.superview }
        let name = v?.accessibilityIdentifier ?? "\(Swift.type(of: r))"
        guard name.hasPrefix("page."), let h = host(String(name.dropFirst(5))) else { return name }
        let at = try? await h.eval("const a = document.activeElement; return a ? a.tagName + '.' + a.className + ' ' + (a.dataset.key ?? a.dataset.group ?? a.placeholder ?? '') + (a.matches(':focus-visible') ? ' ring' : '') : 'none'")
        return "\(name) → \(at as? String ?? "?")"
    }

    private func host(_ page: String) -> PageHost? {
        switch page {
        case "workspace": model.workspacePage.host
        case "agents": model.agentsPage.host
        case "settings", "usage": model.sheetPage.host
        default: if case .terminal(let a)? = model.center { model.sessionPage(a).host } else { nil }
        }
    }

    private func eval(_ page: String, _ js: String) async -> String {
        guard let h = host(page) else { return "no page" }
        do { return "\(try await h.eval(js) ?? "nil")" } catch { return "\(error)" }
    }

    /** Waits until [js] is true in a page, or the focus is at [focus]; says so when it never was. */
    private func until(_ s: [String: Any]) async {
        let end = Date().addingTimeInterval(Double(JSON.int(s["ms"]) ?? 15000) / 1000)
        while Date() < end {
            if let js = s["js"] as? String, await eval(s["page"] as? String ?? "session", js) == "1" { return }
            if let f = s["focus"] as? String, await focus().contains(f) { return }
            if let d = s["decidable"] as? Bool, (model.decidable != nil) == d { return }
            if let t = s["theme"] as? String, model.resolved.theme == t { return }
            if stopped { return }
            if let t = s["settings"] as? Bool, model.settingsOpen == t, (windows.first?.rootViewController?.presentedViewController != nil) == t { return }
            try? await Task.sleep(for: .milliseconds(100))
        }
        note("NEVER: \(s["js"] ?? s["theme"] ?? s["decidable"] ?? s["focus"] ?? s["settings"] ?? "") (focus \(await focus()), presented \(String(describing: windows.first?.rootViewController?.presentedViewController)))")
    }

    /** Waits until the user has answered for [allowed], or until a notification with [text] has come. */
    private func notifications(_ s: [String: Any]) async {
        let center = UNUserNotificationCenter.current()
        let end = Date().addingTimeInterval(Double(JSON.int(s["ms"]) ?? 60000) / 1000)
        var seen: [String] = []
        repeat {
            let status = await center.notificationSettings().authorizationStatus
            seen = await center.deliveredNotifications().map { "\($0.request.content.title) / \($0.request.content.body)" }
            if s["allowed"] as? Bool == true, status != .notDetermined { return note("notifications allowed: \(status == .authorized)") }
            if let t = s["text"] as? String, seen.contains(where: { $0.contains(t) }) { return note("notification came: \(seen.filter { $0.contains(t) })") }
            try? await Task.sleep(for: .milliseconds(250))
        } while Date() < end
        note("NEVER: \(s["text"] ?? "an answer") (\(seen.count) others)")
    }

    /** The windows, AppKit's and UIKit's, and what is presented. */
    /** The window with its title bar, drawn by the window itself, and its three buttons. */
    private func chrome(_ name: String) {
        guard let w = (app?.value(forKey: "windows") as? [NSObject])?.first(where: { "\(Swift.type(of: $0))" == "UINSWindow" }) else { return note("no window") }
        note("chrome active=\(app?.value(forKey: "isActive") ?? "?") key=\(w.value(forKey: "isKeyWindow") ?? "?") main=\(w.value(forKey: "isMainWindow") ?? "?") canMain=\(w.value(forKey: "canBecomeMainWindow") ?? "?") look=\((w.value(forKey: "effectiveAppearance") as? NSObject)?.value(forKey: "name") ?? "?")")
        typealias Button = @convention(c) (NSObject, Selector, Int) -> Unmanaged<NSObject>?
        let sel = NSSelectorFromString("standardWindowButton:")
        for i in 0..<3 {
            guard let b = unsafeBitCast(w.method(for: sel), to: Button.self)(w, sel, i)?.takeUnretainedValue() else { note("button \(i): none"); continue }
            note("button \(i): enabled=\(b.value(forKey: "isEnabled") ?? "?") hidden=\(b.value(forKey: "isHidden") ?? "?") alpha=\(b.value(forKey: "alphaValue") ?? "?") frame=\(b.value(forKey: "frame") ?? "?")")
        }
        guard let view = (w.value(forKey: "contentView") as? NSObject)?.value(forKey: "superview") as? NSObject, let bounds = view.value(forKey: "bounds") as? CGRect else { return }
        typealias Rep = @convention(c) (NSObject, Selector, CGRect) -> Unmanaged<NSObject>?
        typealias Cache = @convention(c) (NSObject, Selector, CGRect, NSObject) -> Void
        typealias Data4 = @convention(c) (NSObject, Selector, UInt, NSDictionary) -> Unmanaged<NSData>?
        let s1 = NSSelectorFromString("bitmapImageRepForCachingDisplayInRect:"), s2 = NSSelectorFromString("cacheDisplayInRect:toBitmapImageRep:"), s3 = NSSelectorFromString("representationUsingType:properties:")
        guard let rep = unsafeBitCast(view.method(for: s1), to: Rep.self)(view, s1, bounds)?.takeUnretainedValue() else { return }
        unsafeBitCast(view.method(for: s2), to: Cache.self)(view, s2, bounds, rep)
        let png = unsafeBitCast(rep.method(for: s3), to: Data4.self)(rep, s3, 4, NSDictionary())?.takeUnretainedValue()
        png?.write(to: out.appendingPathComponent("\(name).png"), atomically: true)
    }

    private func views() {
        note("app active=\(app?.value(forKey: "isActive") ?? "?")")
        for w in app?.value(forKey: "windows") as? [NSObject] ?? [] {
            note("ns \(Swift.type(of: w)) #\(w.value(forKey: "windowNumber") ?? "?") visible=\(w.value(forKey: "isVisible") ?? "?") key=\(w.value(forKey: "isKeyWindow") ?? "?") frame=\(w.value(forKey: "frame") ?? "?") sheets=\((w.value(forKey: "sheets") as? [Any])?.count ?? 0)")
            note("   styleMask=\(w.value(forKey: "styleMask") ?? "?") resizable=\(w.value(forKey: "isResizable") ?? "?") movable=\(w.value(forKey: "isMovable") ?? "?") min=\(w.value(forKey: "minSize") ?? "?") max=\(w.value(forKey: "maxSize") ?? "?") contentMin=\(w.value(forKey: "contentMinSize") ?? "?") contentMax=\(w.value(forKey: "contentMaxSize") ?? "?") behavior=\(w.value(forKey: "collectionBehavior") ?? "?")")
        }
        for w in windows {
            let p = w.rootViewController?.presentedViewController
            note("ui \(Swift.type(of: w)) key=\(w.isKeyWindow) root=\(w.rootViewController.map { "\(Swift.type(of: $0))" } ?? "-") presented=\(p.map { "\(Swift.type(of: $0)) style=\($0.modalPresentationStyle.rawValue) window=\($0.viewIfLoaded?.window.map { "\(Swift.type(of: $0)) \($0 === w)" } ?? "none") frame=\($0.viewIfLoaded?.frame ?? .zero) alpha=\($0.viewIfLoaded?.alpha ?? -1) transition=\($0.isBeingPresented) super=\($0.viewIfLoaded?.superview?.frame ?? .zero)" } ?? "-")")
        }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            note("scene min=\(scene.sizeRestrictions?.minimumSize ?? .zero) max=\(scene.sizeRestrictions?.maximumSize ?? .zero) fullscreen=\(String(describing: scene.sizeRestrictions?.allowsFullScreen))")
        }
        note("settings page window=\(host("settings")?.webView.window != nil)")
    }

    private func shot(_ name: String) {
        // A sheet is a window of its own on the Mac: each is a picture.
        for (i, w) in windows.filter({ !$0.isHidden && $0.bounds.width > 1 }).enumerated() {
            let png = UIGraphicsImageRenderer(bounds: w.bounds).pngData { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: false) }
            try? png.write(to: out.appendingPathComponent(i == 0 ? "\(name).png" : "\(name)-\(i).png"))
            note("shot \(name) \(i): \(Int(w.bounds.width))x\(Int(w.bounds.height)) @\(w.screen.scale) key=\(w.isKeyWindow) \(Swift.type(of: w))")
        }
    }

    // ---------- events ----------

    private static let codes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38,
        "k": 40, "n": 45, "m": 46, "enter": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        // By place, named as a US keyboard prints them (a Norwegian one has other signs there).
        "us-minus": 27, "us-equal": 24, "us-[": 33, "us-]": 30, "us-;": 41, "us-'": 39, "us-\\": 42, ",": 43, ".": 47, "us-/": 44, "us-`": 50, "iso": 10, "+": 27, "-": 44,
    ]

    private let app: NSObject? = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject

    /** The agents a run may write to (`-GjetrOnly t1,t2`, and those it starts). Somebody may be using the app
     *  meanwhile: with any other agent in the middle the run ends there, and nothing more is typed. */
    private lazy var only = Set((UserDefaults.standard.string(forKey: "GjetrOnly") ?? "").split(separator: ",").map(String.init))
    private var stopped = false
    /** A step with `view: true` may look at other agents, with the keys that only move about. */
    private var viewing = false

    private func mayPost() -> Bool {
        if stopped { return false }
        if case .terminal(let a)? = model.center, !only.contains(a), !viewing {
            stopped = true
            note("STOPPED: \(a) is in the middle and is not this run's")
        }
        return !stopped
    }

    private func post(_ e: CGEvent) {
        guard mayPost() else { return }
        guard let cls = NSClassFromString("NSEvent") as? NSObject.Type,
              let ev = cls.perform(NSSelectorFromString("eventWithCGEvent:"), with: e)?.takeUnretainedValue(), let app else { return note("no NSEvent") }
        typealias Post = @convention(c) (NSObject, Selector, AnyObject, Bool) -> Void
        let sel = NSSelectorFromString("postEvent:atStart:")
        unsafeBitCast(app.method(for: sel), to: Post.self)(app, sel, ev, false)
    }

    /** `cmd-shift-up`, `lalt-b`, `ralt-2`, `ctrl-c`: the modifiers go down and up as keys of their own. */
    private func key(_ text: String, repeats: Int = 0, hold: Int = 0) async {
        let mods: [String: (code: CGKeyCode, flags: UInt64)] = [
            "cmd": (55, CGEventFlags.maskCommand.rawValue | 0x8), "shift": (56, CGEventFlags.maskShift.rawValue | 0x2),
            "ctrl": (59, CGEventFlags.maskControl.rawValue | 0x1), "lalt": (58, CGEventFlags.maskAlternate.rawValue | 0x20),
            "ralt": (61, CGEventFlags.maskAlternate.rawValue | 0x40),
        ]
        var held: [(code: CGKeyCode, flags: UInt64)] = []
        var rest = text
        while let m = mods.first(where: { rest.hasPrefix($0.key + "-") && rest.count > $0.key.count + 1 }) {
            held.append(m.value)
            rest.removeFirst(m.key.count + 1)
        }
        guard let code = Self.codes[rest] else { return note("no key \(rest)") }
        let src = CGEventSource(stateID: .privateState)
        var flags: UInt64 = 0x100
        func send(_ c: CGKeyCode, _ down: Bool, modifier: Bool) async {
            guard let e = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: down) else { return note("no event") }
            if modifier { e.type = .flagsChanged }
            let arrow: UInt64 = (123...126).contains(c) ? CGEventFlags.maskNumericPad.rawValue | CGEventFlags.maskSecondaryFn.rawValue : 0
            e.flags = CGEventFlags(rawValue: flags | arrow)
            post(e)
            try? await Task.sleep(for: .milliseconds(25))
        }
        for h in held { flags |= h.flags; await send(h.code, true, modifier: true) }
        await send(code, true, modifier: false)
        for _ in 0..<repeats {
            guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true) else { break }
            e.flags = CGEventFlags(rawValue: flags)
            e.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
            post(e)
            try? await Task.sleep(for: .milliseconds(40))
        }
        if hold > 0 { try? await Task.sleep(for: .milliseconds(hold)) }
        await send(code, false, modifier: false)
        for h in held.reversed() { flags &= ~h.flags; await send(h.code, false, modifier: true) }
    }

    /** One character, by the key that writes it on a Norwegian keyboard. */
    private func type(_ c: Character) async {
        let no: [Character: String] = [
            "@": "us-\\", "$": "shift-4", "€": "ralt-4", "|": "ralt-7", "[": "ralt-8", "]": "ralt-9", "{": "ralt-shift-8", "}": "ralt-shift-9", "\\": "ralt-shift-7",
            " ": "space", "\n": "enter", "æ": "us-'", "ø": "us-;", "å": "us-[", "-": "us-/", "+": "us-minus", "=": "shift-0", "?": "shift-us-minus",
            "!": "shift-1", "\"": "shift-2", "#": "shift-3", "%": "shift-5", "&": "shift-6", "/": "shift-7", "(": "shift-8", ")": "shift-9",
            ";": "shift-,", ":": "shift-.", "_": "shift-us-/", "*": "shift-us-\\", "ü": "us-] u", "é": "us-equal e", "~": "ralt-us-] space", "^": "shift-us-] space",
            "Æ": "shift-us-'", "Ø": "shift-us-;", "Å": "shift-us-[",
        ]
        if let k = no[c] { for part in k.split(separator: " ") { await key(String(part)) }; return }
        let low = String(c).lowercased()
        await key(String(c) == low ? low : "shift-" + low)
    }

    /** [x, y, width, height], as a window manager sets it: what the window made of it. */
    private func resize(_ f: [Double]) {
        guard f.count == 4, let w = (app?.value(forKey: "windows") as? [NSObject])?.first(where: { "\(Swift.type(of: $0))" == "UINSWindow" }) else { return note("no window") }
        typealias Set = @convention(c) (NSObject, Selector, CGRect, Bool) -> Void
        let sel = NSSelectorFromString("setFrame:display:")
        unsafeBitCast(w.method(for: sel), to: Set.self)(w, sel, CGRect(x: f[0], y: f[1], width: f[2], height: f[3]), true)
        note("resize to \(f): \(w.value(forKey: "frame") ?? "?") page \(windows.first?.bounds.size ?? .zero)")
    }

    private func window(_ act: String) {
        guard let app else { return }
        switch act {
        case "hide": _ = app.perform(NSSelectorFromString("hide:"), with: nil)
        case "unhide": _ = app.perform(NSSelectorFromString("unhide:"), with: nil)
        case "minimize": _ = (app.value(forKey: "keyWindow") as? NSObject)?.perform(NSSelectorFromString("miniaturize:"), with: nil)
        case "maximize":
            for w in app.value(forKey: "windows") as? [NSObject] ?? [] where (w.value(forKey: "isVisible") as? Bool) == true && (w.value(forKey: "isZoomed") as? Bool) != true {
                _ = w.perform(NSSelectorFromString("zoom:"), with: nil)
            }
        case "activate":
            typealias Act = @convention(c) (NSObject, Selector, Bool) -> Void
            let sel = NSSelectorFromString("activateIgnoringOtherApps:")
            unsafeBitCast(app.method(for: sel), to: Act.self)(app, sel, true)
        default: note("no window act \(act)")
        }
        note("window \(act): active=\(app.value(forKey: "isActive") ?? "?") hidden=\(app.value(forKey: "isHidden") ?? "?") key=\(app.value(forKey: "keyWindow") != nil)")
    }
}
#endif
