// Gjetr for iPad and iPhone (ADR-0017): a Swift shell around the same TypeScript pages the Android app shows.
import GjetrCore
import SwiftUI
import UserNotifications

@main
struct GjetrApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    #if targetEnvironment(macCatalyst)
    init() {
        // A held key repeats, as in every terminal, instead of offering accents.
        UserDefaults.standard.register(defaults: ["ApplePressAndHoldEnabled": false])
    }
    #endif

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                #if targetEnvironment(macCatalyst)
                .frame(minWidth: MacWindow.least.width, maxWidth: .infinity, minHeight: MacWindow.least.height, maxHeight: .infinity)
                #endif
                // Only the background drops the link: a system prompt, Control Center or the app switcher only
                // make the app inactive for a moment.
                .onChange(of: phase) { _, p in
                    if p == .active { model.active(true) } else if p == .background { model.active(false) }
                }
                .onOpenURL { url in
                    // gjetr://pair?e=<endpoint>, for pairing from a link (and `simctl openurl`).
                    if url.host == "pair", let e = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "e" })?.value {
                        model.pairDraft = e
                        if model.endpoint != nil { model.pairingOpen = true }
                    }
                }
        }
        #if targetEnvironment(macCatalyst)
        .commands { MacCommands(model: model) }
        // No defaultSize: under Catalyst SwiftUI makes it the largest size too, and only full screen goes past it.
        // MacWindow.dress() gives the first window its size.
        .windowResizability(.contentMinSize)
        #endif
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = NotificationInbox.shared
        return true
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Group {
            if model.endpoint == nil {
                PairingView(first: true)
            } else {
                FrameView()
            }
        }
        // The theme's mode for the system's parts (status bar, sheets, dividers) when the user picked one; on
        // `auto` it is the device's already, and leaving it alone keeps `scheme` the device's for traitsChanged.
        .preferredColorScheme(model.prefs.string("appearance") == "auto" ? nil : (model.dark ? .dark : .light))
        .tint(model.color("text").map(Color.init) ?? .accentColor)
        .onAppear {
            model.traitsChanged(dark: scheme == .dark)
            #if targetEnvironment(macCatalyst)
            MacWindow.dress()
            #endif
        }
        .onChange(of: scheme) { _, s in model.traitsChanged(dark: s == .dark) }
        .onReceive(NotificationCenter.default.publisher(for: .gjetrOpen)) { n in
            if let key = n.object as? String, let c = Center.of(key: key) { model.center = c }
        }
    }
}

struct PairingView: View {
    @EnvironmentObject var model: AppModel
    var first = false
    @State private var text = ""
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    #if targetEnvironment(macCatalyst)
    private static let deviceName = "mac"
    #else
    private static let deviceName = "ipad"
    #endif

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Pair with your Gjetr host. On the host, run:")
                    Text("gjetr-live pair --name \(Self.deviceName)").font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    Text("and paste the endpoint it prints (ws://…#token). The host must be on your tailnet, with Tailscale on here.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Endpoint") {
                    TextField("ws://100.x.y.z:7421/v1#token", text: $text, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.system(.body, design: .monospaced))
                        .accessibilityIdentifier("pair.endpoint")
                    if let error { Text(error).foregroundStyle(.red).font(.footnote) }
                    Button("Paste") { if let s = UIPasteboard.general.string { text = s } }
                    Button("Pair") { error = model.pair(text) }
                        .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("pair.go")
                }
                if !first, model.endpoint != nil {
                    Section {
                        Button("Unpair this device", role: .destructive) {
                            model.unpair()
                            model.pairingOpen = false
                        }
                    }
                }
            }
            .navigationTitle("Pair")
            .onAppear { if let d = model.pairDraft { text = d; model.pairDraft = nil } }
            .onChange(of: model.pairDraft) { _, d in if let d { text = d; model.pairDraft = nil } }
            .toolbar {
                if !first { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.pairingOpen = false } } }
            }
        }
    }
}
