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
    static let controller = TerminalController(configuration: configuration(nil))
    private static var applied: TerminalPalette?

    /** The settings, with the theme's colours when there are some (else Ghostty's own). */
    static func configuration(_ p: TerminalPalette?) -> TerminalConfiguration {
        TerminalConfiguration(startingFrom: .default) { b in
            b.withFontSize(13)
            b.withCursorStyleBlink(false)
            if let p {
                b.withBackground(p.background)
                b.withForeground(p.foreground)
                b.withCursorColor(p.cursor)
                b.withSelectionBackground(p.selection)
                for (i, c) in p.ansi.enumerated() { b.withPalette(i, color: c) }
            }
        }
    }

    static func apply(_ p: TerminalPalette?) {
        guard p != applied else { return }
        applied = p
        controller.setTerminalConfiguration(configuration(p))
    }
}

final class TerminalHost: UIView, TermSink, TerminalSurfaceResizeDelegate {
    let addr: String
    private weak var client: HostClient?
    #if targetEnvironment(macCatalyst)
    private let view = MacTerminalView(frame: .zero)
    /** The one in the middle, for the shortcuts that put the focus there. */
    static weak var current: TerminalHost?
    #else
    private let view = UITerminalView(frame: .zero)
    #endif
    private var session: InMemoryTerminalSession!
    private var stream: TermStreams.TermStream?
    private var grid: (cols: Int, rows: Int)?
    private let label = UILabel()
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
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor),
            view.topAnchor.constraint(equalTo: topAnchor),
            view.bottomAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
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
        let bg = model.termPalette.flatMap { UIColor(hex: $0.background) } ?? model.background
        let h = TerminalHost(addr: addr, client: model.client, background: bg)
        DispatchQueue.main.async { h.focus() }
        return h
    }

    func updateUIView(_ uiView: TerminalHost, context: Context) {}

    static func dismantleUIView(_ uiView: TerminalHost, coordinator: ()) {
        uiView.close()
    }
}
