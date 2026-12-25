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
                    if phase == .active { store.reloadDrafts(); store.hub.listen(); consumeIntent() }
                    // Other devices' changes are heard while the app is open, and read on the next return.
                    if phase == .background { store.hub.stopListening() }
                }
                .onReceive(NotificationCenter.default.publisher(for: .otsoRoute)) { _ in consumeIntent() }
        }
        .commands { AppCommands(store: store) }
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
    @State private var editURL = ""
    @State private var news: WhatsNew?

    var body: some View {
        @Bindable var store = store
        Group {
            // Until one half is set up, the Welcome screen offers both ways in.
            if store.account == nil && !store.otso.isConnected {
                NavigationStack { WelcomeView() }
            } else {
                MainTabs(zoom: zoom)
            }
        }
            .sheet(item: Binding(get: { store.otso.pending.map(PendingPairing.init) }, set: { if $0 == nil { store.otso.pending = nil } })) { item in
                PairingSheet(pairing: item.pairing).environment(store)
            }
            .sheet(item: $store.composer, onDismiss: { store.composerClosed() }) { draft in
                NavigationStack { ComposerView(draft: draft) }
                    .environment(store)
                    .zoomTransition(from: store.composerSource, in: zoom)
            }
            .sheet(item: $news, onDismiss: { AppBuild.notesSeen() }) { WhatsNewView(notes: $0.notes) }
            .task {
                // A link or shortcut that opened the app comes first; the notes then wait for the next launch.
                try? await Task.sleep(for: .milliseconds(600))
                if store.composer == nil, store.otso.pending == nil, !store.showSettings, !store.capturing, !store.askingToEditURL { news = WhatsNew(AppBuild.unseenNotes) }
            }
            .sheet(isPresented: $store.showSettings) {
                NavigationStack { SettingsView() }.environment(store)
            }
            .alert("Edit Post", isPresented: Binding(get: { store.askingToEditURL }, set: { store.askingToEditURL = $0 })) {
                TextField("URL", text: $editURL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Cancel", role: .cancel) { editURL = "" }
                Button("Edit") { let url = editURL; editURL = ""; Task { await store.edit(url) } }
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
