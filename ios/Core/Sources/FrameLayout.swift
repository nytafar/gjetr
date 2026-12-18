// The frame's layout policy (#10), the third port of apps/ui/src/frame/layout.ts (after android
// frame/FrameLayout.kt): given the window and the reader's picks, where each side panel goes (docked beside
// the middle or sliding over it), how wide, what the middle keeps, and how settings is laid out. Pure, and
// tested against fixtures/frame/layout.json, the cases the TypeScript and Kotlin read.
import Foundation

public enum Side: String, CaseIterable {
    case workspace, agents
    public var other: Side { self == .workspace ? .agents : .workspace }
}

public struct FramePrefs: Equatable {
    public var dockWorkspace = true
    public var dockAgents = true
    public var widthWorkspace = 320
    public var widthAgents = 340
    public var last: Side = .workspace

    public init(dockWorkspace: Bool = true, dockAgents: Bool = true, widthWorkspace: Int = 320, widthAgents: Int = 340, last: Side = .workspace) {
        self.dockWorkspace = dockWorkspace
        self.dockAgents = dockAgents
        self.widthWorkspace = widthWorkspace
        self.widthAgents = widthAgents
        self.last = last
    }

    public func dock(_ s: Side) -> Bool { s == .workspace ? dockWorkspace : dockAgents }
    public func width(_ s: Side) -> Int { s == .workspace ? widthWorkspace : widthAgents }
    public func withWidth(_ s: Side, _ w: Int) -> FramePrefs {
        var p = self
        if s == .workspace { p.widthWorkspace = w } else { p.widthAgents = w }
        return p
    }
    public func withDock(_ s: Side, _ on: Bool) -> FramePrefs {
        var p = self
        if s == .workspace { p.dockWorkspace = on } else { p.dockAgents = on }
        return p
    }
}

public enum FrameLimits {
    public static let dockFrom = 600
    public static let minMiddle = 320
    public static let minPanel = 240
    public static let maxPanel = 480
    public static let overlayMax = 400
    public static let overlayGutter = 48
    /** Where a dragged width settles when it comes near (android FrameLimits.SNAPS). */
    public static let snaps = [280, 340, 420]
    public static let snapReach = 16
}

/** A docked panel's width while its seam is dragged, and whether it has settled on a snap. */
public struct DragWidth: Equatable {
    public let width: Int
    public let snapped: Bool
    public init(width: Int, snapped: Bool) { self.width = width; self.snapped = snapped }

    /** [width] in bounds, settled on the nearest of the snaps (and [extra], the shell's own: a keyboard half's
     *  width) within reach, and at most [max]. */
    public static func of(_ width: Double, extra: [Int] = [], max: Int = FrameLimits.maxPanel) -> DragWidth {
        let w = Swift.min(Swift.max(Int(width.rounded()), FrameLimits.minPanel), FrameLimits.maxPanel)
        let snap = (extra + FrameLimits.snaps).filter { abs($0 - w) <= FrameLimits.snapReach }.min { abs($0 - w) < abs($1 - w) }
        let d = snap.map { DragWidth(width: $0, snapped: true) } ?? DragWidth(width: w, snapped: false)
        return d.width > max ? DragWidth(width: max, snapped: false) : d
    }
}

public enum PanelPlace: Equatable {
    case docked(width: Int)
    /** why: `off`, `narrow` or `no-room`. */
    case overlay(width: Int, why: String)

    public var width: Int {
        switch self {
        case .docked(let w), .overlay(let w, _): w
        }
    }

    public var isDocked: Bool { if case .docked = self { true } else { false } }
}

public struct FrameLayout: Equatable {
    public let workspace: PanelPlace
    public let agents: PanelPlace
    public let middle: Int
    public let canDock: Bool
    /** `two-pane` or `stacked`. */
    public let settings: String

    public func place(_ s: Side) -> PanelPlace { s == .workspace ? workspace : agents }

    public static func of(windowWidth: Int, prefs: FramePrefs) -> FrameLayout {
        let canDock = windowWidth >= FrameLimits.dockFrom
        func overlay(_ why: String) -> PanelPlace { .overlay(width: min(FrameLimits.overlayMax, windowWidth - FrameLimits.overlayGutter), why: why) }
        if !canDock { return FrameLayout(workspace: overlay("narrow"), agents: overlay("narrow"), middle: windowWidth, canDock: false, settings: "stacked") }

        let room = windowWidth - FrameLimits.minMiddle
        func want(_ s: Side) -> Int? { prefs.dock(s) ? min(max(prefs.width(s), FrameLimits.minPanel), FrameLimits.maxPanel) : nil }
        var ws = want(.workspace)
        var ag = want(.agents)
        if let w = ws, let a = ag, w + a > room {
            let over = w + a - room
            let give = w + a - 2 * FrameLimits.minPanel
            if give >= over {
                let keep = 1.0 - Double(over) / Double(give)
                ws = Int((Double(FrameLimits.minPanel) + Double(w - FrameLimits.minPanel) * keep).rounded(.down))
                ag = Int((Double(FrameLimits.minPanel) + Double(a - FrameLimits.minPanel) * keep).rounded(.down))
            } else if prefs.last == .agents {
                ws = nil
            } else {
                ag = nil
            }
        }
        if let w = ws { ws = min(w, room - (ag ?? 0)) }
        if let a = ag { ag = min(a, room - (ws ?? 0)) }
        if let w = ws, w < FrameLimits.minPanel { ws = nil }
        if let a = ag, a < FrameLimits.minPanel { ag = nil }

        func place(_ s: Side, _ w: Int?) -> PanelPlace { w.map { .docked(width: $0) } ?? overlay(prefs.dock(s) ? "no-room" : "off") }
        return FrameLayout(
            workspace: place(.workspace, ws), agents: place(.agents, ag),
            middle: windowWidth - (ws ?? 0) - (ag ?? 0), canDock: true, settings: "two-pane"
        )
    }

    /** The widest [s] can be dragged to now, with the other side as it is (android maxDockWidth). */
    public func maxDockWidth(windowWidth: Int, _ s: Side) -> Int {
        let taken = place(s.other).isDocked ? place(s.other).width : 0
        return Swift.min(Swift.max(windowWidth - FrameLimits.minMiddle - taken, FrameLimits.minPanel), FrameLimits.maxPanel)
    }

    /** Where a call's controls sit for a Chief of Staff (`chief`) or an agent's line: `pane` or `agents-panel`. */
    public func callPlace(chief: Bool) -> String { chief && agents.isDocked ? "agents-panel" : "pane" }

    /** What [s]'s pin offers: `dock`, `undock`, or nil where the window cannot dock. */
    public func pinOffer(_ s: Side) -> String? {
        if !canDock { return nil }
        return place(s).isDocked ? "undock" : "dock"
    }

    /** The picks after a tap on [s]'s pin. */
    public func pin(_ prefs: FramePrefs, _ s: Side) -> FramePrefs {
        switch pinOffer(s) {
        case nil: return prefs
        case "undock": return prefs.withDock(s, false)
        default:
            var p = prefs.withDock(s, true)
            p.last = s
            return p
        }
    }
}
