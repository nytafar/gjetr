// The terminal on a Mac: the left Option key is Meta (ESC before the key, as Herdr and Ghostty's
// `macos-option-as-alt = left` have it), and the right one writes the keyboard layout's characters, which a
// Norwegian keyboard needs for @ $ | [ ] { } \. UIKit's modifier flags do not say which Option is down, but the
// key itself comes as a press of its own.
#if targetEnvironment(macCatalyst)
import GhosttyTerminal
import UIKit

final class MacTerminalView: UITerminalView {
    /** Bytes for the host, past the emulator's own key encoding. */
    var send: ((Data) -> Void)?
    private var leftOption = false
    /** Keys sent as Meta that are still down: their release is not the emulator's, nor the text they would write. */
    private var metaKeys: [UIKeyboardHIDUsage: Data] = [:]
    /** The Meta key that is down, repeating: the text system has the press as well, and what it writes meanwhile is dropped. */
    private var repeating: Timer?

    private func hold(_ bytes: Data) {
        letGo()
        // The keyboard's own pace (System Settings > Keyboard), in steps of 15 ms.
        let d = UserDefaults.standard
        let delay = d.object(forKey: "InitialKeyRepeat") as? Double ?? 25, pace = d.object(forKey: "KeyRepeat") as? Double ?? 6
        let t = Timer(fire: Date(timeIntervalSinceNow: delay * 0.015), interval: max(pace, 1) * 0.015, repeats: true) { [weak self] t in
            MainActor.assumeIsolated {
                guard let self, self.isFirstResponder else { return t.invalidate() }
                self.send?(bytes)
            }
        }
        RunLoop.main.add(t, forMode: .common)
        repeating = t
    }

    private func letGo() {
        repeating?.invalidate()
        repeating = nil
    }

    /** The key-down AppKit is delivering, when the left Option is in it (its flag 0x20; the right one's is 0x40):
     *  ESC and its key. In the active app UIKit gives Option with a character only as the text it would write,
     *  with no press before it; a held key comes again at the keyboard's own pace. */
    private static func metaText() -> Data? {
        guard let app = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject,
              let e = app.value(forKey: "currentEvent") as? NSObject, e.value(forKey: "type") as? UInt == 10,
              let flags = e.value(forKey: "modifierFlags") as? UInt, flags & 0x20 != 0, flags & 0x140000 == 0, // no ⌘, no Control
              let text = e.value(forKey: "charactersIgnoringModifiers") as? String,
              text.unicodeScalars.count == 1, let c = text.unicodeScalars.first, c.value >= 0x20, c.value != 0x7f, !(0xf700...0xf8ff).contains(c.value) else { return nil }
        return Data([0x1b]) + Data(text.utf8)
    }

    /** What Meta and [key] send; nil for a key the emulator encodes itself (arrows, Return, with Control …). */
    private func meta(_ key: UIKey) -> Data? {
        guard leftOption, key.modifierFlags.isDisjoint(with: [.command, .control]) else { return nil }
        var text = key.charactersIgnoringModifiers
        guard text.count == 1, let c = text.unicodeScalars.first, c.value >= 0x20, c.value != 0x7f, !(0xf700...0xf8ff).contains(c.value) else { return nil }
        if key.modifierFlags.contains(.shift) { text = text.uppercased() }
        return Data([0x1b]) + Data(text.utf8)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for p in presses {
            guard let key = p.key else { continue }
            if key.keyCode == .keyboardLeftAlt { leftOption = true }
            // A release that went elsewhere (the window lost the keyboard with the key down).
            if !key.modifierFlags.contains(.alternate), key.keyCode != .keyboardLeftAlt { leftOption = false }
            guard let bytes = meta(key) else {
                if key.keyCode.rawValue < 0xe0 { letGo() }
                continue
            }
            rest.remove(p)
            metaKeys[key.keyCode] = bytes
            send?(bytes)
            hold(bytes)
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for p in presses {
            guard let key = p.key else { continue }
            if key.keyCode == .keyboardLeftAlt { leftOption = false }
            if metaKeys.removeValue(forKey: key.keyCode) != nil {
                rest.remove(p)
                letGo()
            }
        }
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        leftOption = false
        metaKeys.removeAll()
        letGo()
        super.pressesCancelled(presses, with: event)
    }

    override func resignFirstResponder() -> Bool {
        letGo()
        leftOption = false
        return super.resignFirstResponder()
    }

    override func insertText(_ text: String) {
        if repeating != nil { return }
        if let bytes = Self.metaText() {
            send?(bytes)
            return
        }
        super.insertText(text)
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        // Option with a dead key (Option-¨ is ~ here): the key was sent already.
        if repeating != nil { return unmarkText() }
        if let bytes = Self.metaText() {
            send?(bytes)
            return unmarkText()
        }
        super.setMarkedText(markedText, selectedRange: selectedRange)
    }
}
#endif
