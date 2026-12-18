// Gjetr for iPad and iPhone (ADR-0017): a Swift shell around the same TypeScript pages the Android app shows.
import GjetrCore
import SwiftUI

@main
struct GjetrApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .onChange(of: phase) { _, p in model.active(p == .active) }
                .onOpenURL { url in
                    // gjetr://pair?e=<endpoint>, for pairing from a link (and `simctl openurl`).
                    if url.host == "pair", let e = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "e" })?.value {
                        _ = model.pair(e)
                    }
                }
        }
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
        .onAppear { model.traitsChanged(dark: scheme == .dark) }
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

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Pair with your Gjetr host. On the host, run:")
                    Text("gjetr-live pair --name ipad").font(.system(.body, design: .monospaced)).textSelection(.enabled)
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
            .toolbar {
                if !first { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.pairingOpen = false } } }
            }
        }
    }
}
