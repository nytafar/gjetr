// The native frame (#10, design round 3): the workspace panel on the left and the agents panel on the right,
// each docked beside the middle when the window has room and the reader's pin says so, or sliding over it
// (FrameLayout, tested against fixtures/frame/layout.json). The middle is the top bar and an agent's session
// view or terminal. Settings is the settings page: in the middle's place on the Mac, so the panels around it show
// what is set as it is set; over the whole window on an iPad with room, and a sheet on a phone.
import GjetrCore
import SwiftUI
import UIKit

struct FrameView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        GeometryReader { geo in
            let layout = model.layout(width: geo.size.width)
            ZStack(alignment: .topLeading) {
                Color(model.background).ignoresSafeArea()
                HStack(spacing: 0) {
                    if layout.workspace.isDocked {
                        PageView(host: model.workspacePage.host)
                            .frame(width: CGFloat(layout.workspace.width))
                        Divider()
                    }
                    MiddleView(layout: layout, width: geo.size.width)
                        .frame(maxWidth: .infinity)
                    #if targetEnvironment(macCatalyst)
                        // Under it the session or the terminal stays as it is, attached.
                        .accessibilityHidden(model.settingsOpen)
                        .overlay { if model.settingsOpen { SettingsMiddle() } }
                    #endif
                    if layout.agents.isDocked {
                        Divider()
                        PageView(host: model.agentsPage.host)
                            .frame(width: CGFloat(layout.agents.width))
                    }
                }
                // A seam on each docked panel's inner edge, over the pages so a touch on it reaches it first.
                ForEach(Side.allCases, id: \.self) { side in
                    if layout.place(side).isDocked {
                        let w = CGFloat(layout.place(side).width)
                        ResizeHandle(side: side, width: layout.place(side).width, windowWidth: geo.size.width)
                            .offset(x: side == .workspace ? w - ResizeHandle.grab / 2 : geo.size.width - w - ResizeHandle.grab / 2)
                            .allowsHitTesting(!model.viewerOpen)
                    }
                }
                if let side = model.overlay, !layout.place(side).isDocked {
                    Color.black.opacity(0.35)
                        .ignoresSafeArea()
                        .onTapGesture { model.overlay = nil }
                        .accessibilityIdentifier("scrim")
                    HStack(spacing: 0) {
                        if side == .agents { Spacer(minLength: 0) }
                        PageView(host: side == .workspace ? model.workspacePage.host : model.agentsPage.host)
                            .frame(width: CGFloat(layout.place(side).width))
                            .background(Color(model.background))
                            .shadow(radius: 12)
                        if side == .workspace { Spacer(minLength: 0) }
                    }
                    .transition(.move(edge: side == .workspace ? .leading : .trailing))
                }
            }
            // The keyboard is each pane's own (PageView and the terminal follow keyboardLayoutGuide), not SwiftUI's.
            .ignoresSafeArea(.keyboard)
            .animation(.easeOut(duration: 0.2), value: model.overlay)
            .onAppear {
                model.widthChanged(geo.size.width, height: geo.size.height)
                // On a phone (no room to dock) with nothing open, the agents panel is where to start.
                if let side = UserDefaults.standard.string(forKey: "GjetrPanel").flatMap(Side.init(rawValue:)) {
                    model.overlay = side
                } else if model.center == nil, !layout.agents.isDocked {
                    model.overlay = .agents
                }
                // An unattended run (scripts/sim.sh) has no way to press the gear.
                if UserDefaults.standard.bool(forKey: "GjetrSettings") { model.openSettings() }
            }
            .onChange(of: geo.size) { _, z in model.widthChanged(z.width, height: z.height) }
        }
        #if !targetEnvironment(macCatalyst)
        .modifier(SettingsOver())
        #endif
        .sheet(isPresented: $model.pairingOpen) {
            PairingView().environmentObject(model)
        }
    }
}

/** The seam on a docked panel's inner edge (android Docks.kt ResizeHandle): dragged, it sets the panel's width,
 *  settling on the snaps (and the split keyboard's halves); its grip stands out while held, with the width. */
struct ResizeHandle: View {
    static let grab: CGFloat = 24
    @EnvironmentObject var model: AppModel
    let side: Side
    let width: Int
    let windowWidth: CGFloat
    @State private var start: Int?

    var body: some View {
        let held = model.dragging?.side == side
        ZStack {
            Color.clear.contentShape(Rectangle())
            RoundedRectangle(cornerRadius: min(3, model.corner("pill")))
                .fill(held ? (model.color("accent").map(Color.init) ?? .accentColor) : (model.color("border").map(Color.init) ?? .gray))
                .frame(width: 6, height: held ? 64 : 40)
            if held, let d = model.dragging?.width {
                Text(d.snapped ? "\(d.width) pt · snapped" : "\(d.width) pt")
                    .font(.footnote)
                    .foregroundStyle(model.color("text").map(Color.init) ?? .primary)
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(RoundedRectangle(cornerRadius: min(14, model.corner("pill"))).fill(model.color("surface-raised").map(Color.init) ?? Color(.secondarySystemBackground)))
                    .fixedSize()
                    .offset(y: -56)
            }
        }
        .frame(width: Self.grab)
        .frame(maxHeight: .infinity)
        .animation(.easeOut(duration: 0.15), value: held)
        .gesture(
            DragGesture(minimumDistance: 2, coordinateSpace: .global)
                .onChanged { g in
                    let from = start ?? width
                    if start == nil { start = width }
                    // Toward the middle widens: rightward for the workspace, leftward for the agents.
                    let dx = side == .workspace ? g.translation.width : -g.translation.width
                    model.drag(side, to: Double(from) + dx, windowWidth: windowWidth)
                }
                .onEnded { _ in
                    start = nil
                    model.dragEnd()
                }
        )
        .accessibilityLabel(side == .workspace ? "Resize the workspace" : "Resize the agents")
        .accessibilityIdentifier("resize.\(side.rawValue)")
    }
}

#if targetEnvironment(macCatalyst)
/** Settings, or the usage page, over the middle. The page has its own title and cross, and Escape closes. */
struct SettingsMiddle: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        PageView(host: model.sheetPage.host)
            .id(model.sheetPage.page)
            .background(Color(model.background))
            .onAppear { model.focusMiddle() }
            .onChange(of: model.usageShown) { _, _ in model.focusMiddle() }
    }
}
#else
/** Over the whole window where that is wide (an iPad: the page has room for its list, its choices and the preview), else a sheet. */
private struct SettingsOver: ViewModifier {
    @EnvironmentObject var model: AppModel
    @Environment(\.horizontalSizeClass) private var width

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: shown(wide: false)) { SettingsSheet().environmentObject(model) }
            .fullScreenCover(isPresented: shown(wide: true)) { SettingsSheet().environmentObject(model) }
    }

    private func shown(wide: Bool) -> Binding<Bool> {
        Binding(get: { model.settingsOpen && (width == .regular) == wide }, set: { if !$0, (width == .regular) == wide { model.settingsOpen = false } })
    }
}

struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        // The usage page has its own title and arrow back.
        if model.usageShown { PageView(host: model.sheetPage.host).id("usage").ignoresSafeArea(edges: .bottom) } else { bar }
    }

    private var bar: some View {
        NavigationStack {
            PageView(host: model.settingsPage.host)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("Settings")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            if !model.backInSettings() { model.settingsOpen = false }
                        } label: { Image(systemName: "chevron.backward") }
                            .accessibilityIdentifier("settings.back")
                    }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { model.settingsOpen = false } }
                }
        }
    }
}
#endif

struct MiddleView: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject private var client: HostClient = AppModelRef.client
    let layout: FrameLayout
    let width: CGFloat

    init(layout: FrameLayout, width: CGFloat) {
        self.layout = layout
        self.width = width
    }

    var body: some View {
        VStack(spacing: 0) {
            TopBar(layout: layout, width: width)
            Divider()
            if client.link != .up, model.center != nil, let problem = client.problem {
                Text(problem)
                    .font(.footnote)
                    .frame(maxWidth: .infinity)
                    .padding(8)
                    .background(Color.orange.opacity(0.15))
                    .accessibilityIdentifier("link.problem")
            }
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder private var content: some View {
        switch model.center {
        case .terminal(let addr)?:
            if model.terminalShown(addr) {
                TerminalPane(addr: addr).id("term:" + addr)
            } else {
                PageView(host: model.sessionPage(addr).host).id("session:" + addr)
            }
        case .line(let id)?:
            Placeholder(title: client.lines.first { $0["id"] as? String == id }?["title"] as? String ?? id,
                        text: "This line has no terminal here. Calls to the Chief of Staff are not in this version of the app.")
        case nil:
            Placeholder(title: client.link == .up ? "Pick an agent" : "Connecting…",
                        text: client.problem ?? (client.link == .up ? "Open one from the agents panel." : "Waiting for the host at \(model.endpoint.flatMap { Endpoint.parseOrNil($0)?.address } ?? "?")."))
        }
    }
}

struct Placeholder: View {
    @EnvironmentObject var model: AppModel
    let title: String
    let text: String
    var body: some View {
        VStack(spacing: 8) {
            Text(title).font(.title3.weight(.semibold)).foregroundStyle(model.color("text").map(Color.init) ?? .primary)
            Text(text).font(.callout).foregroundStyle(model.color("text-muted").map(Color.init) ?? .secondary).multilineTextAlignment(.center)
        }
        .padding(32)
        .accessibilityIdentifier("placeholder")
    }
}

struct TopBar: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject private var client: HostClient
    let layout: FrameLayout
    let width: CGFloat

    init(layout: FrameLayout, width: CGFloat) {
        self.layout = layout
        self.width = width
        _client = ObservedObject(wrappedValue: AppModelRef.client)
    }

    private var title: String {
        if let n = model.termInfo["name"] as? String { return n }
        switch model.center {
        case .terminal(let a)?: return a
        case .line(let id)?: return client.lines.first { $0["id"] as? String == id }?["title"] as? String ?? id
        case nil: return client.hostName ?? "Gjetr"
        }
    }

    private var subtitle: String? {
        let parts = [model.termInfo["machine"] as? String, model.termInfo["where"] as? String].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 4) {
            if !layout.workspace.isDocked {
                barButton("sidebar.left", "panel.workspace") { model.togglePanel(.workspace, width: width) }
            }
            linkDot
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(.headline).lineLimit(1).foregroundStyle(ink)
                if let subtitle { Text(subtitle).font(.caption).foregroundStyle(muted).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if case .terminal(let addr)? = model.center {
                let onTerminal = model.terminalShown(addr)
                let canSession = !(model.termInfo["session"] == nil || model.termInfo["session"] is NSNull)
                if canSession || !onTerminal {
                    barButton(onTerminal ? "text.bubble" : "terminal", "view.toggle") {
                        model.showTerminal[addr] = !onTerminal
                    }
                }
            }
            // The workspace panel's foot has Settings; the bar has it only while that panel is not docked.
            if !layout.workspace.isDocked {
                barButton("gearshape", "settings.open") { model.openSettings() }
            }
            if !layout.agents.isDocked {
                barButton("person.2", "panel.agents") { model.togglePanel(.agents, width: width) }
            }
        }
        .padding(.horizontal, 8)
        .frame(height: 48)
        .background(Color(model.background))
    }

    // The theme's own text colours (the system's would follow the device's mode, not the theme's).
    private var ink: Color { model.color("text").map(Color.init) ?? .primary }
    private var muted: Color { model.color("text-muted").map(Color.init) ?? .secondary }

    private var linkDot: some View {
        Circle()
            .fill(client.link == .up ? Color.green : client.link == .connecting ? Color.orange : Color.red)
            .frame(width: 8, height: 8)
            .padding(.horizontal, 4)
            .accessibilityIdentifier("link.\(client.link.rawValue)")
    }

    private func barButton(_ icon: String, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 18)).frame(width: 40, height: 40)
                .foregroundStyle(muted)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

/** The client for views that must redraw on its changes (TopBar). Set once by the model. */
@MainActor
enum AppModelRef {
    static var client: HostClient!
}

/** A page's WKWebView in SwiftUI. The view is the page's own and moves between places (docked or over the middle). */
struct PageView: UIViewRepresentable {
    let host: PageHost

    func makeUIView(context: Context) -> UIView {
        let box = UIView()
        box.backgroundColor = host.webView.backgroundColor
        attach(to: box)
        return box
    }

    func updateUIView(_ box: UIView, context: Context) {
        if host.webView.superview !== box { attach(to: box) }
    }

    private func attach(to box: UIView) {
        host.webView.removeFromSuperview()
        host.webView.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(host.webView)
        NSLayoutConstraint.activate([
            host.webView.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            host.webView.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            host.webView.topAnchor.constraint(equalTo: box.topAnchor),
            // The page ends at the keyboard's top when the keyboard covers it, else at the box's bottom.
            host.webView.bottomAnchor.constraint(lessThanOrEqualTo: box.bottomAnchor),
            host.webView.bottomAnchor.constraint(lessThanOrEqualTo: box.keyboardLayoutGuide.topAnchor),
            {
                let fill = host.webView.bottomAnchor.constraint(equalTo: box.bottomAnchor)
                fill.priority = .defaultHigh
                return fill
            }(),
        ])
    }
}
