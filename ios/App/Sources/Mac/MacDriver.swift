// Unattended runs on the Mac (Debug builds): `-GjetrScript <file>` plays a list of steps inside the app and
// writes what it saw beside it. Keys are made from key codes with the keyboard layout that is on, and given to
// the app's own event queue: the menus, UIKit, WebKit and the terminal get them as they get a typed key, and
// nothing outside this app is touched, so it needs no Accessibility permission.
#if DEBUG && targetEnvironment(macCatalyst)
import CoreGraphics
import GjetrCore
import UIKit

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
        while model.client.link != .up { try? await Task.sleep(for: .milliseconds(200)) }
        for s in steps {
            let what = s["do"] as? String ?? ""
            switch what {
            case "wait": try? await Task.sleep(for: .milliseconds(JSON.int(s["ms"]) ?? 500))
            case "key": await key(s["key"] as? String ?? "")
            case "type": for c in (s["text"] as? String ?? "") { await type(c) }
            case "mouse": await drag(s["from"] as? [Double] ?? [], s["to"] as? [Double] ?? [])
            case "open": model.center = Center.of(key: s["key"] as? String ?? "")
            case "shot": shot(s["name"] as? String ?? "shot")
            case "focus": note("focus \(s["is"] as? String ?? ""): \(await focus())")
            case "eval": note("eval: \(await eval(s["page"] as? String ?? "session", s["js"] as? String ?? ""))")
            case "pasteboard": note("pasteboard: \(UIPasteboard.general.string ?? "nil")")
            case "copy": UIPasteboard.general.string = s["text"] as? String
            case "state": note("state: center=\(model.center?.key ?? "-") terminal=\(model.showTerminal) overlay=\(model.overlay?.rawValue ?? "-") settings=\(model.settingsOpen) scale=\(model.prefs.int("scale")) theme=\(model.resolved.theme) link=\(model.client.link.rawValue) active=\(UIApplication.shared.applicationState.rawValue) decidable=\(model.decidable?.requestId ?? "-")")
            case "window": window(s["act"] as? String ?? "")
            case "request":
                let rep = await model.client.subs.request(JSON.text(s["body"]), timeout: 35)
                note("request: \(rep.code ?? "ok") \(rep.body)")
                if s["open"] as? Bool == true, let a = (JSON.parse(rep.body) as? [String: Any])?["addr"] as? String { model.center = .terminal(addr: a) }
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

    private var windows: [UIWindow] { UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows) }

    private func focus() async -> String {
        guard let r = windows.filter(\.isKeyWindow).compactMap({ responder($0) }).first else { return "nothing (key windows: \(windows.filter(\.isKeyWindow).count))" }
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
        case "settings": model.settingsPage.host
        default: if case .terminal(let a)? = model.center { model.sessionPage(a).host } else { nil }
        }
    }

    private func eval(_ page: String, _ js: String) async -> String {
        guard let h = host(page) else { return "no page" }
        do { return "\(try await h.eval(js) ?? "nil")" } catch { return "\(error)" }
    }

    private func shot(_ name: String) {
        guard let w = windows.first(where: \.isKeyWindow) ?? windows.first else { return note("shot: no window") }
        let png = UIGraphicsImageRenderer(bounds: w.bounds).pngData { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: false) }
        try? png.write(to: out.appendingPathComponent("\(name).png"))
        note("shot \(name): \(Int(w.bounds.width))x\(Int(w.bounds.height)) @\(w.screen.scale)")
    }

    // ---------- events ----------

    private static let codes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38,
        "k": 40, "n": 45, "m": 46, "enter": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        // By place, named as a US keyboard prints them (a Norwegian one has other signs there).
        "us-minus": 27, "us-equal": 24, "us-[": 33, "us-]": 30, "us-;": 41, "us-'": 39, "us-\\": 42, ",": 43, ".": 47, "us-/": 44, "us-`": 50, "iso": 10,
    ]

    private let app: NSObject? = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject

    private func post(_ e: CGEvent) {
        guard let cls = NSClassFromString("NSEvent") as? NSObject.Type,
              let ev = cls.perform(NSSelectorFromString("eventWithCGEvent:"), with: e)?.takeUnretainedValue(), let app else { return note("no NSEvent") }
        typealias Post = @convention(c) (NSObject, Selector, AnyObject, Bool) -> Void
        let sel = NSSelectorFromString("postEvent:atStart:")
        unsafeBitCast(app.method(for: sel), to: Post.self)(app, sel, ev, false)
    }

    /** `cmd-shift-up`, `lalt-b`, `ralt-2`, `ctrl-c`: the modifiers go down and up as keys of their own. */
    private func key(_ text: String) async {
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
        await send(code, false, modifier: false)
        for h in held.reversed() { flags &= ~h.flags; await send(h.code, false, modifier: true) }
    }

    /** One character, by the key that writes it on a Norwegian keyboard. */
    private func type(_ c: Character) async {
        let no: [Character: String] = [
            "@": "ralt-2", "$": "ralt-4", "|": "ralt-7", "[": "ralt-8", "]": "ralt-9", "{": "ralt-shift-8", "}": "ralt-shift-9", "\\": "ralt-shift-7",
            " ": "space", "\n": "enter", "æ": "us-'", "ø": "us-;", "å": "us-[", "-": "us-/", "+": "us-minus", "=": "shift-0", "?": "shift-us-minus",
            "!": "shift-1", "\"": "shift-2", "#": "shift-3", "%": "shift-5", "&": "shift-6", "/": "shift-7", "(": "shift-8", ")": "shift-9",
            ";": "shift-,", ":": "shift-.", "_": "shift-us-/", "'": "us-\\", "*": "shift-us-\\",
        ]
        if let k = no[c] { return await key(k) }
        let low = String(c).lowercased()
        await key(String(c) == low ? low : "shift-" + low)
    }

    /** A drag with the left button, from and to in the window's points from its top left. */
    private func drag(_ a: [Double], _ b: [Double]) async {
        guard a.count == 2, b.count == 2, let cls = NSClassFromString("NSEvent") as? NSObject.Type, let app,
              let win = app.value(forKey: "keyWindow") as? NSObject, let number = win.value(forKey: "windowNumber") as? Int,
              let h = windows.first(where: \.isKeyWindow)?.bounds.height else { return note("no key window for the mouse") }
        typealias Make = @convention(c) (AnyObject, Selector, UInt, CGPoint, UInt, TimeInterval, Int, AnyObject?, Int, Int, Float) -> AnyObject?
        typealias Post = @convention(c) (NSObject, Selector, AnyObject, Bool) -> Void
        let make = NSSelectorFromString("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:")
        let postSel = NSSelectorFromString("postEvent:atStart:")
        guard let m = class_getClassMethod(cls, make) else { return note("no mouse event") }
        let f = unsafeBitCast(method_getImplementation(m), to: Make.self)
        func send(_ type: UInt, _ x: Double, _ y: Double) async {
            guard let e = f(cls, make, type, CGPoint(x: x, y: h - y), 0, ProcessInfo.processInfo.systemUptime, number, nil, 1, 1, type == 2 ? 0 : 1) else { return }
            unsafeBitCast(app.method(for: postSel), to: Post.self)(app, postSel, e, false)
            try? await Task.sleep(for: .milliseconds(30))
        }
        await send(1, a[0], a[1])
        for i in 1...8 { let t = Double(i) / 8; await send(6, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) }
        await send(2, b[0], b[1])
    }

    private func window(_ act: String) {
        guard let app else { return }
        switch act {
        case "hide": _ = app.perform(NSSelectorFromString("hide:"), with: nil)
        case "unhide": _ = app.perform(NSSelectorFromString("unhide:"), with: nil)
        case "minimize": _ = (app.value(forKey: "keyWindow") as? NSObject)?.perform(NSSelectorFromString("miniaturize:"), with: nil)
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
