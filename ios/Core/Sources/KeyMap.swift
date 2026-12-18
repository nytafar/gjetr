// The Mac app's shortcuts (~/.config/gjetr/keys.json), in the form of Herdr's keys.json: a chord and what it
// does, `{"global": {"cmd-1": "focus.workspace"}}`. The app takes Command only: Option writes characters on a
// Norwegian keyboard (@ $ | [ ] { } \) and is the terminal's Meta, and Control is the terminal's.
//
// The file goes on top of the defaults: an action it names has only the file's chords, `null` takes a chord
// away, and an action it does not name keeps its default, so a new one works in an old file.
import Foundation

public struct Chord: Hashable {
    /** One character, or `up`, `down`, `left`, `right`, `enter`, `escape`, `tab`, `space`, `backspace`. */
    public let key: String
    public let shift: Bool
    public let option: Bool
    public let control: Bool

    static let names: Set<String> = ["up", "down", "left", "right", "enter", "escape", "tab", "space", "backspace"]

    /** `cmd-shift-up`; nil for what is not a chord with Command. */
    public init?(_ text: String) {
        var rest = text.lowercased()
        var mods = Set<String>()
        while let m = ["cmd-", "shift-", "alt-", "ctrl-"].first(where: { rest.hasPrefix($0) && rest.count > $0.count }) {
            guard mods.insert(m).inserted else { return nil }
            rest.removeFirst(m.count)
        }
        guard mods.contains("cmd-"), rest.count == 1 || Self.names.contains(rest) else { return nil }
        key = rest
        shift = mods.contains("shift-")
        option = mods.contains("alt-")
        control = mods.contains("ctrl-")
    }

    public var text: String { "cmd-" + (control ? "ctrl-" : "") + (option ? "alt-" : "") + (shift ? "shift-" : "") + key }
}

public enum KeyAction: String, CaseIterable {
    case focusWorkspace = "focus.workspace"
    case focusMiddle = "focus.middle"
    case focusAgents = "focus.agents"
    case focusPrompt = "focus.prompt"
    case viewToggle = "view.toggle"
    case agentPrev = "agent.prev"
    case agentNext = "agent.next"
    case agentPrevWaiting = "agent.prev_waiting"
    case agentNextWaiting = "agent.next_waiting"
    case agentFind = "agent.find"
    case agentInterrupt = "agent.interrupt"
    case agentApprove = "agent.approve"
    case agentDeny = "agent.deny"
    case settings = "app.settings"
    case zoomIn = "app.zoom_in"
    case zoomOut = "app.zoom_out"
    case zoomReset = "app.zoom_reset"
}

public struct KeyMap: Equatable {
    /** Each action's chords, in the order of their text. */
    public private(set) var chords: [KeyAction: [Chord]] = [:]
    /** What the file said that does not hold, for the log. */
    public private(set) var problems: [String] = []

    public static let defaults: [String: String] = [
        "cmd-1": "focus.workspace", "cmd-2": "focus.middle", "cmd-3": "focus.agents",
        "cmd-l": "focus.prompt", "cmd-j": "view.toggle",
        "cmd-up": "agent.prev", "cmd-down": "agent.next",
        "cmd-shift-up": "agent.prev_waiting", "cmd-shift-down": "agent.next_waiting",
        "cmd-k": "agent.find", "cmd-.": "agent.interrupt",
        "cmd-enter": "agent.approve", "cmd-shift-enter": "agent.deny",
        "cmd-,": "app.settings", "cmd-+": "app.zoom_in", "cmd--": "app.zoom_out", "cmd-0": "app.zoom_reset",
    ]
    /** The Mac's own, which no action may take: quit, close, hide, minimise and the text commands. */
    static let reserved: Set<String> = ["cmd-q", "cmd-w", "cmd-h", "cmd-m", "cmd-c", "cmd-v", "cmd-x", "cmd-a", "cmd-z", "cmd-shift-z"]

    /** The file's seed: the defaults, written out for whoever edits it. */
    public static var seed: [String: Any] { ["global": defaults] }

    public init(file: [String: Any] = [:]) {
        let given = file["global"] as? [String: Any] ?? [:]
        if let g = file["global"], !(g is [String: Any]) { problems.append("global is not an object") }
        var map: [Chord: KeyAction] = [:]
        var gone = Set<Chord>()
        for (text, value) in given.sorted(by: { $0.key < $1.key }) {
            guard let chord = Chord(text) else {
                problems.append("\(text): not a chord with cmd")
                continue
            }
            if Self.reserved.contains(chord.text) {
                problems.append("\(text): the Mac's own")
            } else if value is NSNull {
                gone.insert(chord)
            } else if let action = (value as? String).flatMap(KeyAction.init(rawValue:)) {
                map[chord] = action
            } else {
                problems.append("\(text): no action \(value)")
            }
        }
        let named = Set(map.values)
        for (text, name) in Self.defaults {
            let chord = Chord(text)!, action = KeyAction(rawValue: name)!
            if named.contains(action) || map[chord] != nil || gone.contains(chord) { continue }
            map[chord] = action
        }
        for (chord, action) in map { chords[action, default: []].append(chord) }
        for k in chords.keys { chords[k]!.sort { $0.text < $1.text } }
    }
}
