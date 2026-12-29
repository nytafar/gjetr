// The terminal of the agent in the middle: libghostty-spm's UITerminalView on an in-memory session fed from the
// host link (research/ios-terminal.md). The host's bytes go into the emulator with `receive`; what the emulator
// writes (keys, and its replies to queries) goes back on the stream; its grid goes as RESIZE.
//
// - Credit goes back once the bytes are queued for the emulator, held while the emulator's backlog is over its
//   high water (128 KiB, well under hc's 256 KiB window) and sent when it drains.
// - The stream attaches only once the surface reports its grid (terminalDidResize), so hc's first paint is
//   drawn at the right width.
// - Each new attachment starts with RIS (ESC c), as Android does: hc's first paint follows on a clean screen.
// - One TerminalController for the app: two ghostty apps at once abort the process.
import GhosttyTerminal
import GjetrCore
import SwiftUI
import UIKit

@MainActor
enum Ghostty {
    static let controller = TerminalController(configuration: TerminalConfiguration(startingFrom: .default) { b in
        b.withFontSize(13)
        b.withCursorStyleBlink(false)
    })
    private static var applied: TerminalPalette?

    /** The theme's colours, as the library's theme: it writes its theme after the configuration, so colours set
     *  there would lose to its own. The same in both schemes; the app says which palette is shown. */
    static func theme(_ p: TerminalPalette?) -> TerminalTheme {
        guard let p else { return .default }
        let c = TerminalConfiguration { b in
            b.withBackground(p.background)
            b.withForeground(p.foreground)
            b.withCursorColor(p.cursor)
            b.withSelectionBackground(p.selection)
            for (i, c) in p.ansi.enumerated() { b.withPalette(i, color: c) }
        }
        return TerminalTheme(light: c, dark: c)
    }

    static func apply(_ p: TerminalPalette?) {
        guard p != applied else { return }
        applied = p
        controller.setTheme(theme(p))
    }
}

// The key bar (iPad and iPhone) and its split (iPad): a Mac has its keys.
#if !targetEnvironment(macCatalyst)
/** The terminal with its key bar where the app wants it: over the keyboard (the library's way), or handed to the
 *  app while the keyboard is split, to sit between its halves. */
final class KeyedTerminalView: UITerminalView {
    var barBelow = false
    override var inputAccessoryView: UIView? { barBelow ? nil : super.inputAccessoryView }
    /** The library's own bar (its sticky Control, Option and Command live in it). */
    var bar: UIView? { super.inputAccessoryView }

    /** What the named keys say: words, as on the keyboards terminals come from, or the library's Mac signs. */
    private static let words = ["Escape": "Esc", "Tab": "Tab", "Control": "Ctrl", "Option": "Alt", "Command": "Cmd"]
    private static let signs = ["Escape": "escape", "Tab": "arrow.right.to.line", "Control": "control", "Option": "option", "Command": "command"]
    private lazy var named: [(String, UIButton)] = bar.map(Self.buttons)?.compactMap { b in
        b.accessibilityLabel.flatMap { Self.words[$0] == nil ? nil : ($0, b) }
    } ?? []
    private var macKeys = true

    func keys(mac: Bool) {
        guard mac != macKeys else { return }
        macKeys = mac
        for (name, b) in named {
            // The colour now (a held Control is lit); the library keeps it up to date from here on.
            let color = b.tintColor
            if mac {
                b.configuration = nil
                b.setImage(UIImage(systemName: Self.signs[name] ?? ""), for: .normal)
                b.accessibilityLabel = name
            } else {
                b.setImage(nil, for: .normal)
                var c = UIButton.Configuration.plain()
                c.contentInsets = .zero
                c.titleLineBreakMode = .byClipping
                c.baseForegroundColor = color
                c.attributedTitle = AttributedString(Self.words[name] ?? name, attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 13, weight: .semibold)]))
                b.configuration = c
                b.accessibilityLabel = name == "Option" ? "Alt" : name
            }
        }
    }

    private static func buttons(in v: UIView) -> [UIButton] {
        (v as? UIButton).map { [$0] } ?? v.subviews.flatMap(buttons(in:))
    }
}

/** The library's keys on two rows, for the gap between the split keyboard's halves: a row for each of the keyboard's
 *  two lowest. The keys are the library's own buttons, borrowed from its bar and given back. What is used most comes
 *  first in each row, so a narrow gap (upright) shows it without scrolling. */
final class SplitKeyBar: UIView {
    /** From one keyboard row's middle to the next (the 10.2-inch). */
    static let pitch: CGFloat = 51
    private static let key: CGFloat = 36
    /** Over the upper row's keys and under the lower's. */
    private static let pad: CGFloat = 8
    static let height = pitch + key + 2 * pad
    /** From the lower row's middle to the bar's bottom. */
    static let below = key / 2 + pad

    private let glass: UIVisualEffectView
    /** The bar's corners, as the prompt box's in the shape that applies. */
    var corner: CGFloat = 26 { didSet { glass.layer.cornerRadius = corner } }
    private let rows = [UIStackView(), UIStackView()]
    private weak var home: UIStackView?
    private var taken: [UIView] = []

    init() {
        if #available(iOS 26, *) {
            let e = UIGlassEffect(style: .regular)
            e.isInteractive = true
            glass = UIVisualEffectView(effect: e)
        } else {
            glass = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
        }
        super.init(frame: .zero)
        glass.clipsToBounds = true
        glass.layer.cornerRadius = corner
        glass.layer.cornerCurve = .continuous
        let scroll = UIScrollView()
        scroll.showsHorizontalScrollIndicator = false
        let both = UIStackView(arrangedSubviews: rows)
        both.axis = .vertical
        both.spacing = Self.pitch - Self.key
        for row in rows {
            row.spacing = 8
            row.distribution = .equalSpacing
        }
        addSubview(glass)
        glass.contentView.addSubview(scroll)
        scroll.addSubview(both)
        for v in [glass, scroll, both] { v.translatesAutoresizingMaskIntoConstraints = false }
        let content = scroll.contentLayoutGuide, frame = scroll.frameLayoutGuide
        NSLayoutConstraint.activate([
            glass.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            glass.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            glass.topAnchor.constraint(equalTo: topAnchor),
            glass.bottomAnchor.constraint(equalTo: bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: glass.contentView.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: glass.contentView.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor),
            both.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 10),
            both.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -10),
            both.topAnchor.constraint(equalTo: content.topAnchor, constant: Self.pad),
            both.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -Self.pad),
            both.widthAnchor.constraint(greaterThanOrEqualTo: frame.widthAnchor, constant: -20),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    /** Takes the keys out of the library's [bar]: the arrows and then the signs above, Escape, Tab and the modifiers
     *  and then the rest below. */
    func take(from bar: UIView) {
        guard taken.isEmpty, let stack = Self.stack(in: bar) else { return }
        home = stack
        taken = stack.arrangedSubviews
        taken.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
        // The library's order: escape to command (5), the arrows (4), the signs, paste; dots between the groups.
        let keys = taken.filter { $0 is UIButton }
        let held = keys.prefix(5), rest = keys.dropFirst(5)
        let upper = rest.prefix((keys.count + 1) / 2)
        upper.forEach(rows[0].addArrangedSubview)
        (Array(held) + rest.dropFirst(upper.count)).forEach(rows[1].addArrangedSubview)
    }

    func giveBack() {
        for row in rows {
            row.arrangedSubviews.forEach { row.removeArrangedSubview($0); $0.removeFromSuperview() }
        }
        taken.forEach { home?.addArrangedSubview($0) }
        taken = []
    }

    private static func stack(in v: UIView) -> UIStackView? {
        (v as? UIStackView) ?? v.subviews.lazy.compactMap(stack(in:)).first
    }
}

#endif

final class TerminalHost: UIView, TermSink, TerminalSurfaceResizeDelegate {
    let addr: String
    /** Whether there is a key bar to name the keys of: the iPad and the iPhone. A Mac has its own keyboard. */
    #if targetEnvironment(macCatalyst)
    static let hasKeyBar = false
    #else
    static let hasKeyBar = true
    #endif
    private weak var client: HostClient?
    #if targetEnvironment(macCatalyst)
    private let view = MacTerminalView(frame: .zero)
    /** The one in the middle, for the shortcuts that put the focus there. */
    static weak var current: TerminalHost?
    #else
    private let view = KeyedTerminalView(frame: .zero)
    #endif
    private var session: InMemoryTerminalSession!
    private var stream: TermStreams.TermStream?
    private var grid: (cols: Int, rows: Int)?
    private let label = UILabel()
    private var bottom: NSLayoutConstraint!
    #if !targetEnvironment(macCatalyst)
    /** Where the key bar sits while the keyboard is split. */
    private let slot = SplitKeyBar()
    private var gap: KeyboardSplit.Gap?
    #endif
    #if !targetEnvironment(macCatalyst)
    func corner(_ c: CGFloat) { slot.corner = c }
    #endif
    // Credit held while the emulator is behind.
    private let creditLock = NSLock()
    private var backlogged = false
    private var held: [() -> Void] = []

    init(addr: String, client: HostClient, background: UIColor) {
        self.addr = addr
        self.client = client
        super.init(frame: .zero)
        backgroundColor = background
        session = InMemoryTerminalSession(
            write: { [weak self] data in
                DispatchQueue.main.async { self?.stream?.input(data) }
            },
            // The session's resize mixes real layouts with Ghostty's placeholders (research/ios-terminal.md §6);
            // the grid the host gets is the surface's own (terminalDidResize).
            resize: { _ in },
            suppressesPixelOnlyResizes: true
        )
        session.setOutputBacklogHandler(highWater: 128 * 1024, lowWater: 32 * 1024) { [weak self] on in
            self?.backlog(on)
        }
        #if targetEnvironment(macCatalyst)
        view.send = { [weak self] in self?.stream?.input($0) }
        Self.current = self
        #endif
        view.configuration = TerminalSurfaceOptions(backend: .inMemory(session))
        view.controller = Ghostty.controller
        view.delegate = self
        view.accessibilityIdentifier = "terminal.surface"
        view.translatesAutoresizingMaskIntoConstraints = false
        addSubview(view)
        label.font = .preferredFont(forTextStyle: .footnote)
        label.textColor = .secondaryLabel
        label.translatesAutoresizingMaskIntoConstraints = false
        label.accessibilityIdentifier = "terminal.state"
        addSubview(label)
        #if !targetEnvironment(macCatalyst)
        slot.isHidden = true
        slot.accessibilityIdentifier = "terminal.splitbar"
        addSubview(slot)
        #endif
        bottom = view.bottomAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor)
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor),
            view.topAnchor.constraint(equalTo: topAnchor),
            bottom,
            label.centerXAnchor.constraint(equalTo: centerXAnchor),
            label.bottomAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor, constant: -8),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    deinit {
        stream?.close()
    }

    func close() {
        stream?.close()
        stream = nil
    }

    @discardableResult
    func focus() -> Bool { view.window != nil && view.becomeFirstResponder() }

    #if !targetEnvironment(macCatalyst)
    func keys(mac: Bool) { view.keys(mac: mac) }

    // ---------- the split keyboard ----------

    /** The keyboard split (its gap in this view), or not: the keys move between its halves, on the two
     *  lowest rows' lines, and back over the keyboard. */
    func split(_ g: KeyboardSplit.Gap?) {
        guard g != gap else { return }
        let moved = (g == nil) != (gap == nil)
        gap = g
        if moved {
            if g == nil { slot.giveBack() } else if let bar = view.bar { slot.take(from: bar) }
            view.barBelow = g != nil
            view.reloadInputViews()
            slot.isHidden = g == nil
        }
        setNeedsLayout()
        layoutIfNeeded()
    }

    override func layoutSubviews() {
        if let gap {
            // The lower row's middle on the keyboard's lowest row's, the upper one on the row over it.
            let top = bounds.height - CGFloat(gap.foot) + SplitKeyBar.below - SplitKeyBar.height
            slot.frame = CGRect(x: CGFloat(gap.left), y: top, width: bounds.width - CGFloat(gap.left + gap.right), height: SplitKeyBar.height)
            // Down to the bar where the panels end at the halves; where the halves cover the terminal's sides,
            // it ends at the keyboard's top, so no text is under the keys.
            let covered = max(gap.left, gap.right) > Self.slack
            bottom.constant = covered ? -CGFloat(gap.height) : top - 4 - bounds.height
        } else {
            bottom.constant = 0
        }
        super.layoutSubviews()
    }

    /** How far a half may reach in over the terminal's side before its text would be covered. */
    private static let slack = 4
    #endif

    /** The emulator's grid: the first real one opens the stream; later ones go as RESIZE. */
    private func resized(_ cols: Int, _ rows: Int) {
        guard cols > 1, rows > 1 else { return }
        grid = (cols, rows)
        if let stream {
            stream.resize(cols: cols, rows: rows)
        } else if let client {
            stream = client.terms.open(addr: addr, cols: cols, rows: rows, sink: self)
        }
    }

    private func backlog(_ on: Bool) {
        var release: [() -> Void] = []
        creditLock.lock()
        backlogged = on
        if !on {
            release = held
            held.removeAll()
        }
        creditLock.unlock()
        release.forEach { $0() }
    }

    // ---------- TermSink ----------

    func termStart() {
        session.receive(Data([0x1b, 0x63]))
        #if DEBUG
        // Unattended runs: `-GjetrTermType 'text'` types once into the first terminal that attaches, through
        // the emulator's own input path. `\\r`, `\\e` and `\\n` stand for Return, Escape and newline.
        if let text = UserDefaults.standard.string(forKey: "GjetrTermType"), !Self.typed {
            Self.typed = true
            let bytes = text.replacingOccurrences(of: "\\r", with: "\r").replacingOccurrences(of: "\\e", with: "\u{1b}").replacingOccurrences(of: "\\n", with: "\n")
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                // Each Return on its own, a moment after what comes before it (escape sequences stay whole).
                var chunks: [String] = []
                var cur = ""
                for ch in bytes {
                    if ch == "\r" {
                        if !cur.isEmpty { chunks.append(cur) }
                        chunks.append("\r")
                        cur = ""
                    } else { cur.append(ch) }
                }
                if !cur.isEmpty { chunks.append(cur) }
                for (i, c) in chunks.enumerated() {
                    DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.6) { self?.session.sendInput(Data(c.utf8)) }
                }
            }
        }
        #endif
    }

    #if DEBUG
    private static var typed = false
    #endif

    func termData(_ bytes: Data, done: @escaping () -> Void) {
        session.receive(bytes)
        creditLock.lock()
        if backlogged {
            held.append(done)
            creditLock.unlock()
        } else {
            creditLock.unlock()
            done()
        }
    }

    func termResize(cols: Int, rows: Int) {}

    func terminalDidResize(columns: Int, rows: Int) {
        resized(columns, rows)
    }

    func termState(_ state: TermStreamState) {
        label.text = switch state {
        case .live: nil
        case .waiting: "Waiting for the host…"
        case .attaching: "Attaching…"
        case .closed(let reason): "The terminal closed (\(reason))."
        case .failed(_, let message): message
        case .detached: nil
        }
        label.isHidden = label.text == nil
    }
}

struct TerminalPane: UIViewRepresentable {
    @EnvironmentObject var model: AppModel
    let addr: String

    func makeUIView(context: Context) -> TerminalHost {
        model.themeTerminal()
        let h = TerminalHost(addr: addr, client: model.client, background: background)
        #if !targetEnvironment(macCatalyst)
        h.keys(mac: model.prefs.string("termKeys") == "mac")
        h.corner(min(26, model.corner("box")))
        #endif
        model.split.terminal = h
        DispatchQueue.main.async { h.focus() }
        // A keyboard already split (from the session view) sends no new frame.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak split = model.split] in split?.update() }
        return h
    }

    func updateUIView(_ uiView: TerminalHost, context: Context) {
        uiView.backgroundColor = background
        #if !targetEnvironment(macCatalyst)
        uiView.keys(mac: model.prefs.string("termKeys") == "mac")
        uiView.corner(min(26, model.corner("box")))
        #endif
    }

    /** The terminal's own background, around it and behind the split keyboard's key bar. */
    private var background: UIColor { model.termPalette.flatMap { UIColor(hex: $0.background) } ?? model.background }

    static func dismantleUIView(_ uiView: TerminalHost, coordinator: ()) {
        uiView.close()
    }
}
