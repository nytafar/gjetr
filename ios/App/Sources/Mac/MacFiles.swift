// The Mac's two files in ~/.config/gjetr (plans/mac-v1.md, section 6): settings.json and keys.json. They are the
// truth; the settings page writes the same file. The pairing is not in them: the endpoint with its token is in
// the Keychain, and settings.json only says which host it is.
#if targetEnvironment(macCatalyst)
import Foundation
import GjetrCore
import os

@MainActor
enum MacFiles {
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "settings")

    /** `GJETR_CONFIG_DIR` (a run of its own), a throwaway folder under the unit tests, else ~/.config/gjetr. */
    static let dir: URL = {
        let env = ProcessInfo.processInfo.environment
        if let d = env["GJETR_CONFIG_DIR"], !d.isEmpty { return URL(fileURLWithPath: d, isDirectory: true) }
        if env["XCTestConfigurationFilePath"] != nil || NSClassFromString("XCTestCase") != nil {
            return FileManager.default.temporaryDirectory.appendingPathComponent("gjetr-tests-\(ProcessInfo.processInfo.processIdentifier)")
        }
        return URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appendingPathComponent(".config/gjetr")
    }()

    static let settings = SettingsFile(url: dir.appendingPathComponent("settings.json"), seed: ShellPrefs.defaults)
    static let keys = SettingsFile(url: dir.appendingPathComponent("keys.json"), seed: KeyMap.seed)

    static func keyMap() -> KeyMap {
        let m = KeyMap(file: keys.values)
        for p in m.problems { log.error("keys.json: \(p, privacy: .public)") }
        return m
    }

    static func report(_ prefs: ShellPrefs) {
        for name in prefs.refused { log.error("settings.json: \(name, privacy: .public) has a value it cannot have; the default applies") }
    }

    // ---------- the frame's picks, under `frame` ----------

    static func loadFrame() -> FramePrefs {
        let f = settings.values["frame"] as? [String: Any] ?? [:], w = f["width"] as? [String: Any] ?? [:]
        var p = FramePrefs()
        if let d = JSON.bool(f["dockWorkspace"]) { p.dockWorkspace = d }
        if let d = JSON.bool(f["dockAgents"]) { p.dockAgents = d }
        if let last = (f["last"] as? String).flatMap(Side.init(rawValue:)) { p.last = last }
        for s in Side.allCases {
            if let n = JSON.int(w[s.rawValue]), (FrameLimits.minPanel...FrameLimits.maxPanel).contains(n) { p = p.withWidth(s, n) }
        }
        return p
    }

    static func saveFrame(_ p: FramePrefs) {
        var f = settings.values["frame"] as? [String: Any] ?? [:]
        var w = f["width"] as? [String: Any] ?? [:]
        f["dockWorkspace"] = p.dockWorkspace
        f["dockAgents"] = p.dockAgents
        f["last"] = p.last.rawValue
        for s in Side.allCases { w[s.rawValue] = p.width(s) }
        f["width"] = w
        settings.put("frame", f)
    }

    /** Which host this is, without the secret. Read by people and agents, not by the app. */
    static func saveHost(_ e: Endpoint?, name: String?) {
        let now: [String: Any]? = e.map { e in
            var o: [String: Any] = ["address": e.address]
            if let name { o["name"] = name }
            return o
        }
        if !JSON.equal(settings.values["host"], now) { settings.put("host", now) }
    }
}
#endif
