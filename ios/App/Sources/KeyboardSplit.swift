// The split keyboard on an iPad (its two halves at the screen's sides): iOS reports it as a full-width keyboard,
// as a docked one, but the keyboard layout guide stays down (it follows only a docked keyboard). The session page
// then gets the gap between the halves, and its prompt box fits into it at the keyboard's height (ui.css,
// `:root[data-kb='split']`): the box stays at the bottom and the halves type around it.
import UIKit

@MainActor
final class KeyboardSplit {
    /** The halves' widths, measured on the 10.2-inch iPad (the same in both orientations). */
    static let leftHalf: CGFloat = 266
    static let rightHalf: CGFloat = 288
    static let halfHeight: CGFloat = 271

    /** Where the gap is in the page, in its CSS pixels (points): from its left and right edges, and how tall. */
    struct Gap: Equatable {
        let left: Int
        let right: Int
        let height: Int
    }

    private var frame: CGRect = .zero
    private var watches: [NSObjectProtocol] = []
    /** The page to tell: the session in the middle, if there is one. */
    var page: () -> PageHost? = { nil }
    private var told: (PageHost, Gap?)?

    init() {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        for n in [UIResponder.keyboardDidChangeFrameNotification, UIResponder.keyboardDidHideNotification] {
            watches.append(NotificationCenter.default.addObserver(forName: n, object: nil, queue: .main) { [weak self] note in
                let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect) ?? .zero
                let hidden = n == UIResponder.keyboardDidHideNotification
                MainActor.assumeIsolated {
                    self?.frame = hidden ? .zero : end
                    // After the layout the change brings has settled, so the guide says where it is now.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self?.update() }
                }
            })
        }
    }

    func update() {
        guard let page = page() else { return }
        let gap = Self.forced ?? measure(page.webView)
        #if DEBUG
        let box = page.webView.superview
        KeyboardLog.write("split kb=\(NSCoder.string(for: frame)) guide=\(box.map { NSCoder.string(for: $0.keyboardLayoutGuide.layoutFrame) } ?? "-") page=\(NSCoder.string(for: page.webView.convert(page.webView.bounds, to: nil))) gap=\(String(describing: gap))")
        #endif
        if let (p, g) = told, p === page, g == gap { return }
        told = (page, gap)
        let js: String
        if let gap {
            js = "(()=>{const r=document.documentElement;r.dataset.kb='split';r.style.setProperty('--gj-kb-left','\(gap.left)px');r.style.setProperty('--gj-kb-right','\(gap.right)px');r.style.setProperty('--gj-kb-height','\(gap.height)px')})()"
        } else {
            js = "(()=>{const r=document.documentElement;delete r.dataset.kb;['--gj-kb-left','--gj-kb-right','--gj-kb-height'].forEach(n=>r.style.removeProperty(n))})()"
        }
        Task { _ = try? await page.eval(js) }
    }

    /** A page loaded again starts without the gap. */
    func forget() { told = nil }

    private func measure(_ web: WKWebViewLike) -> Gap? {
        guard let window = web.window, let box = web.superview else { return nil }
        let screen = window.bounds
        let kb = frame
        // Up and full width: a docked or a split keyboard (a floating one is narrower). Where iOS puts a split one
        // varies (its frame's top was 760, 797 and 808 in portrait for the same halves), so only its size counts.
        guard kb.height > 120, kb.width >= screen.width - 1, kb.minY < screen.maxY else { return nil }
        // The guide raised: docked, and the page already ends above it.
        let guide = box.keyboardLayoutGuide.layoutFrame
        if guide.height > box.safeAreaInsets.bottom + 1 { return nil }
        let page = web.convert(web.bounds, to: nil)
        let gapFrom = Self.leftHalf, gapTo = screen.width - Self.rightHalf
        let left = max(0, gapFrom - page.minX), right = max(0, page.maxX - gapTo)
        if left + right >= page.width - 120 { return nil }
        // The halves stand on the screen's bottom, 271 pt tall on the 10.2-inch (iOS says 268 or 271).
        let tall = max(kb.height, Self.halfHeight)
        return Gap(left: Int(left.rounded()), right: Int(right.rounded()), height: Int((tall - (screen.maxY - page.maxY)).rounded()))
    }

    #if DEBUG
    /** Unattended runs (no split keyboard on the simulator): `-GjetrSplit "left,right,height"`. */
    static var forced: Gap? {
        guard let s = UserDefaults.standard.string(forKey: "GjetrSplit") else { return nil }
        let n = s.split(separator: ",").compactMap { Int($0) }
        return n.count == 3 ? Gap(left: n[0], right: n[1], height: n[2]) : nil
    }
    #else
    static let forced: Gap? = nil
    #endif
}

typealias WKWebViewLike = UIView
