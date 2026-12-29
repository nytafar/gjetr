// The Mac's menus and what they do. Every shortcut is a menu item (so it is seen, and the menu takes it before
// a page or the terminal does), with its chord from keys.json; the menus are built again when that file changes.
#if targetEnvironment(macCatalyst)
import GjetrCore
import SwiftUI
import UIKit

extension Chord {
    var shortcut: KeyboardShortcut? {
        let named: [String: KeyEquivalent] = [
            "up": .upArrow, "down": .downArrow, "left": .leftArrow, "right": .rightArrow, "enter": .return,
            "escape": .escape, "tab": .tab, "space": .space, "backspace": .delete,
        ]
        guard let k = named[key] ?? key.first.map({ KeyEquivalent($0) }) else { return nil }
        var mods: EventModifiers = .command
        if shift { mods.insert(.shift) }
        if option { mods.insert(.option) }
        if control { mods.insert(.control) }
        return KeyboardShortcut(k, modifiers: mods)
    }
}

struct MacCommands: Commands {
    @ObservedObject var model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {}
        CommandGroup(replacing: .appSettings) { item("Settings…", .settings) }
        CommandGroup(before: .toolbar) {
            item("Session or Terminal", .viewToggle)
            Divider()
            item("Larger", .zoomIn)
            item("Smaller", .zoomOut)
            item("Standard Size", .zoomReset)
            Divider()
        }
        CommandMenu("Go") {
            item("Workspace", .focusWorkspace)
            item("Middle", .focusMiddle)
            item("Agents", .focusAgents)
            item("Prompt", .focusPrompt)
            Divider()
            item("Find Agent…", .agentFind)
            item("Previous Agent", .agentPrev)
            item("Next Agent", .agentNext)
            item("Previous Waiting Agent", .agentPrevWaiting)
            item("Next Waiting Agent", .agentNextWaiting)
        }
        CommandMenu("Agent") {
            item("Allow", .agentApprove).disabled(model.decidable == nil)
            item("Deny", .agentDeny).disabled(model.decidable == nil)
            Divider()
            item("Interrupt", .agentInterrupt).disabled(!model.interruptible)
        }
    }

    /** One item per chord the action has (the file may give it two), and one without when it has none. */
    private func item(_ title: String, _ action: KeyAction) -> some View {
        let chords: [Chord?] = model.keys.chords[action] ?? [nil]
        return ForEach(Array(chords.enumerated()), id: \.offset) { _, chord in
            Button(title) { model.perform(action) }.keyboardShortcut(chord?.shortcut)
        }
    }
}

extension AppModel {
    static let scales = [85, 100, 115, 130, 150]

    func perform(_ action: KeyAction) {
        guard endpoint != nil, !pairingOpen else { return }
        // The panels are beside the settings, and the zoom is one of them; the rest is for what they lie over.
        if ![.settings, .zoomIn, .zoomOut, .zoomReset, .focusWorkspace, .focusAgents, .focusMiddle, .agentFind].contains(action) { settingsOpen = false }
        switch action {
        case .focusWorkspace: focusPanel(.workspace)
        case .focusAgents: focusPanel(.agents)
        case .focusMiddle: focusMiddle()
        case .focusPrompt:
            if case .terminal(let addr)? = center, terminalShown(addr), hasSession { showTerminal[addr] = false }
            focusMiddle()
        case .viewToggle: toggleView()
        case .agentPrev: agentsPage.event(ShellCodec.step(by: -1, waiting: false))
        case .agentNext: agentsPage.event(ShellCodec.step(by: 1, waiting: false))
        case .agentPrevWaiting: agentsPage.event(ShellCodec.step(by: -1, waiting: true))
        case .agentNextWaiting: agentsPage.event(ShellCodec.step(by: 1, waiting: true))
        case .agentFind: focusPanel(.agents, what: "find")
        case .agentInterrupt: interrupt()
        case .agentApprove: decide("approve")
        case .agentDeny: decide("deny")
        case .settings: if settingsOpen, !usageShown { settingsOpen = false } else { openSettings() }
        case .zoomIn: zoom(Self.scales.first { $0 > prefs.int("scale") })
        case .zoomOut: zoom(Self.scales.last { $0 < prefs.int("scale") })
        case .zoomReset: zoom(100)
        }
    }

    private func zoom(_ to: Int?) {
        if let to { set("scale", String(to)) }
    }

    // ---------- focus ----------

    func focusPanel(_ side: Side, what: String = "list") {
        if !layout(width: lastWidth).place(side).isDocked { overlay = side }
        let page: ShellPage = side == .workspace ? workspacePage : agentsPage
        seekFocus {
            // Over the middle it is in the window only once SwiftUI has placed it.
            guard page.host.takeFocus(), (try? await page.host.eval("return document.documentElement.dataset.ready === '1'")) as? Bool == true else { return false }
            page.event(ShellCodec.focus(what))
            return true
        }
    }

    /** The settings while they are there; else the terminal, or the session's prompt box; the card in its place when the agent waits for an answer. */
    func focusMiddle() {
        overlay = nil
        seekFocus { [weak self] in
            if let self, self.settingsOpen { return self.sheetPage.host.takeFocus() }
            guard let self, case .terminal(let addr)? = self.center else { return true }
            if self.terminalShown(addr) { return TerminalHost.current?.addr == addr && TerminalHost.current!.focus() }
            let page = self.sessionPage(addr)
            guard page.host.takeFocus() else { return false }
            return (try? await page.host.eval("""
            if (document.documentElement.dataset.ready !== '1') return false;
            const shown = (e) => e && !e.disabled && e.getClientRects().length > 0;
            const at = [document.querySelector('textarea.herdr-native-prompt-input'), ...document.querySelectorAll('.herdr-native-waiting-action, .herdr-native-waiting textarea')].find(shown);
            at?.focus({ focusVisible: true });
            return !!at;
            """)) as? Bool ?? false
        }
    }

    /** The prompt box is back after a question had its place: the keyboard, which was nowhere, is in it again.
     *  Never the other way: somebody typing when a question comes would press its button with the next space, and
     *  answer it with the Return after that. ⌘L goes to the question. */
    func followPrompt(_ addr: String) {
        let page = sessionPage(addr)
        guard !terminalShown(addr), page.host.hasFocus else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            _ = try? await page.host.eval("""
            const box = document.querySelector('textarea.herdr-native-prompt-input');
            if (document.activeElement === document.body && box && !box.disabled && box.getClientRects().length > 0) box.focus();
            """)
        }
    }

    /** Tries [take] until it holds, for a few seconds: a page still loading, a view not placed yet. A newer wish ends it. */
    private func seekFocus(_ take: @escaping @MainActor () async -> Bool) {
        focusTask?.cancel()
        focusTask = Task { @MainActor in
            for _ in 0..<60 {
                if Task.isCancelled { return }
                if await take() { return }
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }

    // ---------- the agent in the middle ----------

    var hasSession: Bool { !(termInfo["session"] == nil || termInfo["session"] is NSNull) }

    private func toggleView() {
        guard case .terminal(let addr)? = center else { return }
        let onTerminal = terminalShown(addr)
        guard hasSession || !onTerminal else { return }
        showTerminal[addr] = !onTerminal
        focusMiddle()
    }

    var interruptible: Bool { if case .terminal? = center { termInfo["attention"] as? String == "working" } else { false } }

    private func interrupt() {
        guard interruptible, case .terminal(let addr)? = center else { return }
        Task { @MainActor in
            let rep = await client.subs.request(JSON.text(["t": "term.stop", "addr": addr, "how": "interrupt"]), timeout: 20)
            Self.log.info("interrupt \(addr, privacy: .public): \(rep.code ?? "ok", privacy: .public)")
        }
    }

    /** Allow or Deny on what the agent in the middle waits for, as from its notification. */
    private func decide(_ decision: String) {
        guard let d = decidable else { return }
        let ok = alerts.decide(addr: d.addr, requestId: d.requestId, decision)
        if ok { decidable = nil } // once: a second press is not an answer to the next question
    }

    // ---------- the files ----------

    /** settings.json was changed by another hand: everything it decides, again. */
    func settingsChanged() {
        MacFiles.report(prefs)
        frame = MacFiles.loadFrame()
        prefsChanged()
        pushPanels()
    }

    func followFiles() {
        MacFiles.report(prefs)
        MacFiles.settings.onChange = { [weak self] in MainActor.assumeIsolated { self?.settingsChanged() } }
        MacFiles.keys.onChange = { [weak self] in MainActor.assumeIsolated { self?.keys = MacFiles.keyMap() } }
        MacFiles.settings.watch()
        MacFiles.keys.watch()
    }
}

/** The window: its least size, and the app's own bar in the title bar's place. */
enum MacWindow {
    static let least = CGSize(width: 480, height: 400)

    @MainActor static func dress() {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            scene.sizeRestrictions?.minimumSize = least
            scene.sizeRestrictions?.maximumSize = CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
            // Once: after that macOS remembers where the window was.
            if !UserDefaults.standard.bool(forKey: "windowSized") {
                UserDefaults.standard.set(true, forKey: "windowSized")
                let at = scene.effectiveGeometry.systemFrame.origin
                scene.requestGeometryUpdate(.Mac(systemFrame: CGRect(origin: at, size: CGSize(width: 1280, height: 852))))
            }
            scene.titlebar?.titleVisibility = .hidden
            scene.titlebar?.toolbar = nil
        }
    }
}
#endif
