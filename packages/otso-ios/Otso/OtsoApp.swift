import SwiftUI
import OtsoKit

@main
struct OtsoApp: App {
    @State private var store = AppStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .tint(Theme.tint)
                .preferredColorScheme(debugColorScheme)
                .onOpenURL { store.reloadDrafts(); store.handle($0) }
                .task {
                    await store.refresh()
                    consumeIntent()
                    #if DEBUG
                    let args = ProcessInfo.processInfo.arguments
                    if args.contains("--run-note-intent") {
                        let intent = ComposeNoteIntent()
                        intent.text = "Intent handoff with preserved text"
                        _ = try? await intent.perform()
                    }
                    if let index = args.firstIndex(of: "--route"), args.indices.contains(index + 1), let url = URL(string: args[index + 1]) {
                        store.handle(url)
                    }
                    #endif
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { store.reloadDrafts(); consumeIntent() }
                }
                .onReceive(NotificationCenter.default.publisher(for: .otsoRoute)) { _ in consumeIntent() }
        }
    }

    private var debugColorScheme: ColorScheme? {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : nil
        #else
        return nil
        #endif
    }

    private func consumeIntent() {
        guard let value = SharedStorage.defaults.string(forKey: "pendingRoute"), let url = URL(string: value) else { return }
        SharedStorage.defaults.removeObject(forKey: "pendingRoute")
        store.reloadDrafts()
        store.handle(url)
    }
}

extension Notification.Name { static let otsoRoute = Notification.Name("OtsoRoute") }

struct RootView: View {
    @Environment(AppStore.self) private var store
    @Namespace private var zoom

    var body: some View {
        @Bindable var store = store
        Group {
            if store.account == nil && !store.otso.isConnected {
                SignInView().transition(.opacity)
            } else if store.account == nil {
                // Paired with an Otso server but not signed in to a website: the archive on its own.
                NavigationStack { ArchiveView().toolbar { ArchiveOnlyToolbar() } }.transition(.opacity)
            } else {
                NavigationStack { HomeView(zoom: zoom) }.transition(.opacity)
            }
        }
        .animation(.smooth, value: store.account == nil)
        .animation(.smooth, value: store.otso.isConnected)
        .sheet(item: Binding(get: { store.otso.pending.map(PendingPairing.init) }, set: { if $0 == nil { store.otso.pending = nil } })) { item in
            PairingSheet(pairing: item.pairing).environment(store)
        }
        .sheet(item: $store.composer) { draft in
            NavigationStack { ComposerView(draft: draft) }
                .environment(store)
                .zoomTransition(from: store.composerSource, in: zoom)
        }
        .sheet(isPresented: $store.showSettings) {
            NavigationStack { SettingsView() }.environment(store)
        }
        .alert(store.error ?? "", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }
}

private struct PendingPairing: Identifiable {
    let pairing: OtsoPairing
    var id: String { pairing.server.absoluteString + pairing.token }
}

/// With only an Otso server connected: its settings, and a way to add a website.
private struct ArchiveOnlyToolbar: ToolbarContent {
    @Environment(AppStore.self) private var store
    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            NavigationLink { OtsoServerSettingsView() } label: { Label("Otso Server", systemImage: "gearshape") }
        }
    }
}
