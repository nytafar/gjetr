// The split keyboard on an iPad (its two halves at the screen's sides): iOS reports it as a full-width keyboard,
// as a docked one, but the keyboard layout guide stays down (it follows only a docked keyboard). The session page
// then gets the gap between the halves, and its prompt box fits into it at the keyboard's height (ui.css,
// `:root[data-kb='split']`): the box stays at the bottom and the halves type around it. That is for
// upright; held sideways there is room, and the box keeps its usual look at the bottom, in from a half that would
// cover its end (`data-kb='inset'`). The terminal gets the same
// gap, and puts its keys there on two rows (TerminalPane.swift).
import UIKit

@MainActor
final class KeyboardSplit {
    /** The halves' widths, measured on the 10.2-inch iPad (the same in both orientations). */
    static let leftHalf: CGFloat = 266
    static let rightHalf: CGFloat = 288
    /** How far the box reaches in under each half. */
    static let under = 24

    /** Where the gap is in the page, in its CSS pixels (points): from its left and right edges, and how tall. */
    struct Gap: Equatable {
        let left: Int
        let right: Int
        /** From the keyboard's top to the page's bottom: the box is at least this tall. */
        let height: Int
        /** From the page's bottom up to the middle of the keyboard's lowest row (space): where the buttons sit. */
        let foot: Int
    }
    /** The lowest row's middle, above the keyboard's bottom edge (the 10.2-inch, both orientations). */
    static let rowFromBottom: CGFloat = 30

    private var frame: CGRect = .zero
    private var watches: [NSObjectProtocol] = []
    /** The page to tell: the session in the middle, if there is one. */
    var page: () -> PageHost? = { nil }
    /** What a page is told: nothing, the box recomposed into the gap, or only kept clear of the halves. */
    private enum Fit: Equatable { case usual, fill(Gap), inset(Int, Int) }
    private var told: (PageHost, Fit)?
    /** The terminal on screen, when the middle shows one. */
    weak var terminal: TerminalHost?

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
        guard UIDevice.current.userInterfaceIdiom == .pad || Self.forced != nil else { return }
        #if !targetEnvironment(macCatalyst)
        if let terminal, terminal.window != nil {
            let gap = Self.forced ?? measure(terminal, guide: terminal)
            #if DEBUG
            KeyboardLog.write("split terminal kb=\(NSCoder.string(for: frame)) guide=\(NSCoder.string(for: terminal.keyboardLayoutGuide.layoutFrame)) page=\(NSCoder.string(for: terminal.convert(terminal.bounds, to: nil))) gap=\(String(describing: gap))")
            #endif
            terminal.split(gap)
        }
        #endif
        guard let page = page() else { return }
        let gap = Self.forced ?? page.webView.superview.flatMap { measure(page.webView, guide: $0) }
        #if DEBUG
        let box = page.webView.superview
        KeyboardLog.write("split kb=\(NSCoder.string(for: frame)) guide=\(box.map { NSCoder.string(for: $0.keyboardLayoutGuide.layoutFrame) } ?? "-") page=\(NSCoder.string(for: page.webView.convert(page.webView.bounds, to: nil))) gap=\(String(describing: gap))")
        #endif
        let window = page.webView.window?.bounds.size ?? .zero
        let fit: Fit = switch gap {
        case nil: .usual
        case let g? where window.width <= window.height: .fill(g)
        case let g?: max(g.left, g.right) > 0 ? .inset(g.left, g.right) : .usual
        }
        if let (p, f) = told, p === page, f == fit { return }
        told = (page, fit)
        let js: String
        switch fit {
        case .fill(let gap):
            // The box reaches in under each half (its rounded corners hide behind the keys) and down to the
            // page's bottom; its margins are worked out against where its parent puts it.
            js = """
            (()=>{const r=document.documentElement,s=r.style;r.dataset.kb='split';
            s.setProperty('--gj-kb-height','\(gap.height)px');s.setProperty('--gj-kb-foot','\(gap.foot)px');
            const box=document.querySelector('.herdr-native-prompt-box');if(!box)return;
            s.setProperty('--gj-kb-ml','0px');s.setProperty('--gj-kb-mr','0px');s.setProperty('--gj-kb-mb','0px');
            const p=box.parentElement.getBoundingClientRect(),cs=getComputedStyle(box.parentElement),under=\(Self.under);
            const left=p.left+parseFloat(cs.paddingLeft),right=p.right-parseFloat(cs.paddingRight);
            s.setProperty('--gj-kb-ml',(\(gap.left)-under-left)+'px');
            s.setProperty('--gj-kb-mr',(right-(innerWidth-\(gap.right))-under)+'px');
            s.setProperty('--gj-kb-mb',(box.getBoundingClientRect().bottom-innerHeight)+'px');
            // The buttons' middle on the lowest row's: what the layout misses, the foot's padding takes up.
            const send=box.querySelector('.herdr-native-prompt-send');if(!send)return;
            const b=send.getBoundingClientRect(),off=(innerHeight-\(gap.foot))-(b.top+b.height/2);
            s.setProperty('--gj-kb-foot',(\(gap.foot)-off)+'px');})()
            """
        case .inset(let left, let right):
            js = """
            (()=>{const s=document.documentElement.style,box=document.querySelector('.herdr-native-prompt-box');if(!box)return;
            const b=box.getBoundingClientRect(),cs=getComputedStyle(box),room=8;
            s.setProperty('--gj-kb-ml',(parseFloat(cs.marginLeft)+Math.max(0,\(left)+room-b.left))+'px');
            s.setProperty('--gj-kb-mr',(parseFloat(cs.marginRight)+Math.max(0,b.right-(innerWidth-\(right)-room)))+'px');
            document.documentElement.dataset.kb='inset';})()
            """
        case .usual:
            js = ""
        }
        // From the page as it is without a split keyboard, so one fit never measures the last one's.
        let clear = "(()=>{const r=document.documentElement;delete r.dataset.kb;['--gj-kb-height','--gj-kb-foot','--gj-kb-ml','--gj-kb-mr','--gj-kb-mb'].forEach(n=>r.style.removeProperty(n))})();"
        Task { _ = try? await page.eval(clear + js) }
    }

    /** A page loaded again starts without the gap. */
    func forget() { told = nil }

    /** The gap in [view], with the keyboard guide of [box] (the view itself, or the one it sits in). */
    private func measure(_ view: UIView, guide box: UIView) -> Gap? {
        guard let window = view.window else { return nil }
        let screen = window.bounds
        let kb = frame
        // Up and full width: a docked or a split keyboard (a floating one is narrower). A split one can be dragged
        // up, so it need not reach the bottom; its frame says where its halves are.
        guard kb.height > 120, kb.width >= screen.width - 1, kb.minY < screen.maxY else { return nil }
        // The guide raised: docked, and the page already ends above it.
        let guide = box.keyboardLayoutGuide.layoutFrame
        if guide.height > box.safeAreaInsets.bottom + 1 { return nil }
        let page = view.convert(view.bounds, to: nil)
        let gapFrom = Self.leftHalf, gapTo = screen.width - Self.rightHalf
        let left = max(0, gapFrom - page.minX), right = max(0, page.maxX - gapTo)
        if left + right >= page.width - 120 { return nil }
        let height = page.maxY - kb.minY
        let foot = page.maxY - kb.maxY + Self.rowFromBottom
        return Gap(left: Int(left.rounded()), right: Int(right.rounded()), height: Int(height.rounded()), foot: Int(foot.rounded()))
    }

    #if DEBUG
    /** Unattended runs (no split keyboard on the simulator): `-GjetrSplit "left,right,height,foot"`. */
    static var forced: Gap? {
        guard let s = UserDefaults.standard.string(forKey: "GjetrSplit") else { return nil }
        let n = s.split(separator: ",").compactMap { Int($0) }
        return n.count == 4 ? Gap(left: n[0], right: n[1], height: n[2], foot: n[3]) : nil
    }
    #else
    static let forced: Gap? = nil
    #endif
}
