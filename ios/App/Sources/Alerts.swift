// Notifications while the app is open (ADR-0017: no APNs in this version, so nothing reaches the device
// while the app is in the background). The shell follows the host's alert set (design 11, section 6) and
// notifies on ids it has not seen, and takes back notifications whose ids left the set, as android
// AgentAlerter/AlertSetRules do. Allow and Deny on a permission go back as `term.decide`.
import Foundation
import GjetrCore
import os
import UIKit
import UserNotifications

@MainActor
final class Alerts: NSObject {
    private static let log = Logger(subsystem: "dev.kaupang.gjetr", category: "alerts")
    private static let category = "permission"
    private let client: HostClient
    private var release: (() -> Void)?
    private var seen: Set<String>?
    private(set) var allowed = false { didSet { if allowed != oldValue { onAllowed?() } } }
    var onAllowed: (() -> Void)?
    /** The terminal in the middle with the app in front: nothing for what the reader is looking at. */
    var onScreen: (() -> String?)?
    /** Whether a kind is on in the settings (permission, question, error, done). */
    var wants: ((String) -> Bool)?
    /** The permission requests that can be answered now, by the agent's address. */
    private(set) var decidable: [String: String] = [:]
    var onDecidable: (() -> Void)?
    /** A tap on a notification: open that agent. */
    var onOpen: ((String) -> Void)?

    init(client: HostClient) {
        self.client = client
        super.init()
    }

    func start() {
        let center = UNUserNotificationCenter.current()
        // The delegate is NotificationInbox, set at launch (a tap that starts the app arrives before this).
        // Allow and Deny bring the app to the front: in the background there is no link to send them on.
        let allow = UNNotificationAction(identifier: "approve", title: "Allow", options: [.authenticationRequired, .foreground])
        let deny = UNNotificationAction(identifier: "deny", title: "Deny", options: [.authenticationRequired, .destructive, .foreground])
        center.setNotificationCategories([UNNotificationCategory(identifier: Self.category, actions: [allow, deny], intentIdentifiers: [])])
        // Unattended runs (`-GjetrNoNotificationPrompt YES`) cannot answer the system's question.
        if !UserDefaults.standard.bool(forKey: "GjetrNoNotificationPrompt") {
            center.requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
                Task { @MainActor in self.allowed = ok }
            }
        }
        center.getNotificationSettings { s in
            Self.log.info("notifications: authorization \(s.authorizationStatus.rawValue, privacy: .public), alerts \(s.alertSetting.rawValue, privacy: .public)")
        }
        follow()
        NotificationInbox.shared.attach { [weak self] r, done in Task { @MainActor in await self?.respond(r); done() } }
    }

    private func follow() {
        release?()
        release = client.subs.subscribe(SessionCodec.whatAlerts) { [weak self] m in
            Task { @MainActor in self?.received(m) }
        }
    }

    /** Follows the set again from scratch (a new pairing: the old host's ids mean nothing). */
    func restart() {
        seen = nil
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        follow()
    }

    func refreshPermission() {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            let ok = s.authorizationStatus == .authorized || s.authorizationStatus == .provisional
            Task { @MainActor in self.allowed = ok }
        }
    }

    func openSettings() {
        #if targetEnvironment(macCatalyst)
        let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "")"
        #else
        let page = UIApplication.openNotificationSettingsURLString
        #endif
        if let url = URL(string: page) { UIApplication.shared.open(url) }
    }

    private func received(_ m: Subs3.Message) {
        if m.t == "sub.end" {
            // The host ended the subscription: ask again shortly, or no notification would come again.
            Self.log.info("alerts ended: \(m.code ?? "", privacy: .public)")
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(5))
                self.follow()
            }
            return
        }
        guard m.t == "sub.snap" || m.t == "sub.patch" else { return }
        guard let body = JSON.parse(m.body) as? [String: Any], let list = body["alerts"] as? [[String: Any]] else { return }
        let ids = Set(list.compactMap { $0["id"] as? String })
        decidable = [:]
        for a in list {
            if let addr = a["addr"] as? String, let id = Self.requestId(a) { decidable[addr] = id }
        }
        onDecidable?()
        Self.log.info("alerts \(m.t, privacy: .public): \(ids.sorted().joined(separator: ","), privacy: .public)")
        let center = UNUserNotificationCenter.current()
        // The first set after start is what already stood: no burst of old notifications.
        guard let before = seen else {
            seen = ids
            return
        }
        let gone = before.subtracting(ids)
        if !gone.isEmpty { center.removeDeliveredNotifications(withIdentifiers: Array(gone)) }
        seen = ids
        for a in list {
            guard let id = a["id"] as? String, !before.contains(id), let kind = a["kind"] as? String else { continue }
            guard ["permission", "question", "done", "error", "machine-down"].contains(kind) else { continue }
            let pref = kind == "machine-down" ? "machineDown" : kind
            if let wants, !wants(pref) { Self.log.info("alert \(id, privacy: .public): \(pref, privacy: .public) is off"); continue }
            if let addr = a["addr"] as? String, addr == onScreen?() { continue }
            post(id: id, kind: kind, a)
        }
    }

    /** The request in an alert that Allow and Deny can answer, or nil. */
    private static func requestId(_ a: [String: Any]) -> String? {
        let request = a["request"] as? [String: Any]
        guard a["kind"] as? String == "permission", (a["actions"] as? [String])?.contains("approve") == true,
              request?["decidable"] as? Bool == true else { return nil }
        return request?["id"] as? String
    }

    func decide(addr: String, requestId: String, _ decision: String) -> Bool {
        let ok = client.send("term.decide", ["reqId": "ios-d\(Int.random(in: 1000...999_999))", "addr": addr, "requestId": requestId, "decision": decision])
        Self.log.info("decide \(decision, privacy: .public) on \(addr, privacy: .public): \(ok)")
        return ok
    }

    private func post(id: String, kind: String, _ a: [String: Any]) {
        let c = UNMutableNotificationContent()
        let name = (a["name"] as? String) ?? (a["addr"] as? String) ?? "An agent"
        let request = a["request"] as? [String: Any]
        switch kind {
        case "permission":
            c.title = "\(name) needs your permission"
            c.body = (request?["summary"] as? String) ?? "Open it to answer."
            if Self.requestId(a) != nil { c.categoryIdentifier = Self.category }
        case "question":
            c.title = "\(name) has a question"
            c.body = (request?["summary"] as? String) ?? "Open it to answer."
        case "done":
            c.title = "\(name) is done"
            c.body = (a["last"] as? String) ?? ""
        case "error":
            c.title = "\(name) stopped on an error"
            c.body = (a["message"] as? String) ?? ""
        default:
            c.title = "\(a["machine"] as? String ?? "A machine") is down"
        }
        c.sound = .default
        var info: [String: Any] = ["kind": kind]
        if let addr = a["addr"] { info["addr"] = addr }
        if let rid = request?["id"] { info["requestId"] = rid }
        c.userInfo = info
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { error in
            Self.log.info("alert \(id, privacy: .public) posted: \(error.map { "\($0)" } ?? "ok", privacy: .public)")
        }
    }

    /** A tap or an action. A decision waits for the link (the app has just come to the front). */
    private func respond(_ r: UNNotificationResponse) async {
        let info = r.notification.request.content.userInfo
        let action = r.actionIdentifier
        guard let addr = info["addr"] as? String else { return }
        if action == "approve" || action == "deny", let requestId = info["requestId"] as? String {
            client.start()
            let until = Date().addingTimeInterval(20)
            while client.link != .up, Date() < until { try? await Task.sleep(for: .milliseconds(200)) }
            let ok = decide(addr: addr, requestId: requestId, action)
            if !ok { onOpen?(addr) } // not sent: the agent opens, where the question can be answered
        } else {
            onOpen?(addr)
        }
    }
}

/**
 * The notification centre's delegate from launch on (set in the app delegate), so a tap that starts the app is
 * not lost: responses wait here until Alerts attaches.
 */
final class NotificationInbox: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = NotificationInbox()
    typealias Handler = (UNNotificationResponse, @escaping () -> Void) -> Void
    private let lock = NSLock()
    private var handler: Handler?
    private var waiting: [(UNNotificationResponse, () -> Void)] = []

    func attach(_ h: @escaping Handler) {
        lock.lock()
        handler = h
        let w = waiting
        waiting = []
        lock.unlock()
        for (r, done) in w { h(r, done) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        lock.lock()
        if let h = handler {
            lock.unlock()
            h(response, done)
        } else {
            waiting.append((response, done))
            lock.unlock()
        }
    }
}

extension Notification.Name {
    static let gjetrOpen = Notification.Name("gjetr.open")
}
