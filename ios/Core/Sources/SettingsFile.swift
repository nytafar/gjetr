// A settings file the app and the reader both write (the Mac's ~/.config/gjetr/settings.json and keys.json):
// one JSON object, read at start and again whenever it changes on disk. The file is the truth. A write
// changes only the names it is about, so keys this app does not know stay, and goes through a rename, so
// nobody reads half a file. A file that does not parse is left alone, and what was read last still applies.
import Foundation
import os

public final class SettingsFile {
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "settings")

    public let url: URL
    public private(set) var values: [String: Any] = [:]
    /** The file changed on disk by someone else's hand. Called on the main thread. */
    public var onChange: (() -> Void)?

    private var sources: [DispatchSourceFileSystemObject] = []
    private var pending: DispatchWorkItem?
    /** What is on disk does not parse: writing would lose it. */
    public private(set) var broken = false

    /** Reads [url], or makes it with [seed] when there is none. */
    public init(url: URL, seed: [String: Any] = [:]) {
        self.url = url
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if FileManager.default.fileExists(atPath: target.path) {
            _ = read()
        } else {
            values = seed
            write()
        }
    }

    deinit { sources.forEach { $0.cancel() } }

    /** The file behind a link (a dotfiles repository): the rename must replace that one, not the link. */
    private var target: URL { url.resolvingSymlinksInPath() }

    /** Takes what is on disk. True when it differs from what was held. */
    @discardableResult
    private func read() -> Bool {
        guard let data = try? Data(contentsOf: target) else { return false } // between a delete and its replacement
        guard let o = JSON.parse(data) as? [String: Any] else {
            if !broken { Self.log.error("\(self.url.lastPathComponent, privacy: .public) is not a JSON object; the settings read before still apply") }
            broken = true
            return false
        }
        broken = false
        if JSON.equal(o, values) { return false }
        values = o
        return true
    }

    /** Sets [name] (nil removes it), on top of whatever is on disk now. False when the file could not be written. */
    @discardableResult
    public func put(_ name: String, _ value: Any?) -> Bool {
        // Someone may have written a moment ago, before the watch said so: their change stays, and is told.
        let theirs = read()
        values[name] = value
        let ok = write()
        if theirs { DispatchQueue.main.async { [weak self] in self?.onChange?() } }
        return ok
    }

    @discardableResult
    private func write() -> Bool {
        guard !broken else {
            Self.log.error("\(self.url.lastPathComponent, privacy: .public) not written: it does not parse, and what is in it would be lost")
            return false
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: values, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            try (data + Data("\n".utf8)).write(to: target, options: .atomic)
            return true
        } catch {
            Self.log.error("\(self.url.lastPathComponent, privacy: .public) not written: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    /** Follows the file: the folder for a rename over it, and the file itself for a write in place. */
    public func watch() {
        sources.forEach { $0.cancel() }
        sources = [target.deletingLastPathComponent(), target].compactMap { at in
            let fd = open(at.path, O_EVTONLY)
            guard fd >= 0 else { return nil }
            let s = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .extend, .rename, .delete], queue: .main)
            s.setEventHandler { [weak self] in self?.touched() }
            s.setCancelHandler { close(fd) }
            s.resume()
            return s
        }
    }

    private func touched() {
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            let changed = self.read()
            self.watch() // the name may be another file now
            // Again after the watch is on the new file: a write between the read and the watch.
            if self.read() || changed { self.onChange?() }
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: work)
    }
}
