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
    /** The text system has the press as well and writes its character a moment later. */
    private var swallow = false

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
                if key.keyCode.rawValue < 0xe0 { swallow = false }
                continue
            }
            rest.remove(p)
            metaKeys[key.keyCode] = bytes
            swallow = true
            send?(bytes)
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
                swallow = false
            }
        }
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        leftOption = false
        metaKeys.removeAll()
        swallow = false
        super.pressesCancelled(presses, with: event)
    }

    override func insertText(_ text: String) {
        if swallow { return }
        super.insertText(text)
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        // Option with a dead key (Option-¨ is ~ here): the key was sent already.
        if swallow { return unmarkText() }
        super.setMarkedText(markedText, selectedRange: selectedRange)
    }
}
#endif
