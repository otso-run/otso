import SwiftUI
import OtsoKit

/// The app's two halves and search.
enum AppTab: Hashable { case vault, publish, search }

/// Vault and Publish, plus search: a Liquid Glass tab bar on iPhone, a sidebar on iPad and the Mac.
/// Either half works on its own; a half that isn't set up yet shows how to add it.
struct MainTabs: View {
    @Environment(AppStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass
    let zoom: Namespace.ID

    var body: some View {
        @Bindable var store = store
        tabs
            .sheet(isPresented: $store.capturing) { CaptureView().environment(store) }
            // Open on drafts and posts, or on the Vault when only that half is set up.
            .onAppear { if store.account == nil && store.otso.isConnected { store.tab = .vault } }
            // Show what was just set up.
            .onChange(of: store.otso.isConnected) { _, paired in if paired { store.tab = .vault } }
    }

    @ViewBuilder private var tabs: some View {
        @Bindable var store = store
        if #available(iOS 18.0, *) {
            TabView(selection: $store.tab) {
                Tab("Vault", systemImage: "archivebox", value: AppTab.vault) {
                    Columns { VaultTab(searchField: false) }
                }
                Tab("Publish", systemImage: "pencil.tip", value: AppTab.publish) {
                    NavigationStack { PublishTab(zoom: zoom) }
                }
                Tab(value: AppTab.search, role: .search) {
                    // Always shown, not tucked under the large title until the list is pulled down.
                    Columns { SearchTab() }
                        .searchable(text: $store.searchQuery, isPresented: $store.searchFocused, placement: sizeClass == .regular ? .automatic : .navigationBarDrawer(displayMode: .always), prompt: "Search everything")
                }
            }
            .tabViewStyle(.sidebarAdaptable)
            .modifier(GlassTabBar(zoom: zoom))
        } else {
            TabView(selection: $store.tab) {
                NavigationStack { VaultTab(searchField: true) }
                    .tabItem { Label("Vault", systemImage: "archivebox") }
                    .tag(AppTab.vault)
                NavigationStack { PublishTab(zoom: zoom) }
                    .tabItem { Label("Publish", systemImage: "pencil.tip") }
                    .tag(AppTab.publish)
            }
        }
    }
}

/// The tab bar shrinks while scrolling, and the glass bar above it holds the main action.
private struct GlassTabBar: ViewModifier {
    let zoom: Namespace.ID

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            // Always attached: adding and removing the accessory makes the tab bar jump.
            content
                .tabBarMinimizeBehavior(.onScrollDown)
                .tabViewBottomAccessory { ActionBar().matchedTransitionSource(id: AppStore.composeSource, in: zoom) }
        } else {
            content
        }
    }
}

/// Whether the glass bar above the tabs is on screen. It is only on iPhone-sized windows with iOS 26;
/// elsewhere (older systems, the iPad and Mac sidebar) the same actions sit in the toolbar.
func showsActionBar(_ sizeClass: UserInterfaceSizeClass?) -> Bool {
    if #available(iOS 26.0, *) { return sizeClass == .compact }
    return false
}

/// The main action of the tab on show: write a post in Publish, capture in the Vault.
/// When that half isn't set up, the other half's action stands in.
@available(iOS 26.0, *)
private struct ActionBar: View {
    @Environment(AppStore.self) private var store
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    private var publishes: Bool {
        let canPublish = store.account != nil, canCapture = store.otso.canCapture
        return store.tab == .publish ? canPublish || !canCapture : !canCapture && canPublish
    }

    var body: some View {
        HStack(spacing: 4) {
            if publishes {
                ComposeMenu(title: "Write a Note")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .disabled(store.account == nil)
                if placement == .expanded, store.account != nil {
                    if store.preferences.visibleKinds.contains(.photo) {
                        Button("New Photo", systemImage: "camera") { store.compose(.photo) }
                            .labelStyle(.iconOnly)
                            .frame(width: 44, height: 44)
                    }
                    Button("Voice Note", systemImage: "mic") { store.composeVoiceNote() }
                        .labelStyle(.iconOnly)
                        .frame(width: 44, height: 44)
                }
            } else {
                Button { store.capturing = true } label: {
                    Label("Capture a Thought", systemImage: "square.and.pencil")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .disabled(!store.otso.canCapture)
                .accessibilityIdentifier("archive.capture")
            }
        }
        .padding(.horizontal, 16)
        .tint(.primary)
    }
}

/// New Post: tap for the first post type, touch and hold for every other kind.
struct ComposeMenu: View {
    @Environment(AppStore.self) private var store
    var title = "New Post"

    var body: some View {
        Menu {
            ForEach(store.preferences.visibleKinds) { kind in
                Button { store.compose(kind) } label: { Label(kind.title, systemImage: kind.symbol) }
            }
            Divider()
            Button { store.composeVoiceNote() } label: { Label("Voice Note", systemImage: "mic") }
            Button { store.askingToEditURL = true } label: { Label("Edit Post…", systemImage: "pencil.line") }
        } label: {
            Label(title, systemImage: "square.and.pencil")
        } primaryAction: {
            store.compose(store.preferences.visibleKinds.first ?? .note)
        }
        .accessibilityIdentifier("compose")
    }
}

/// Settings: everything when signed in to a site, otherwise the Otso server's settings.
struct SettingsButton: ToolbarContent {
    @Environment(AppStore.self) private var store
    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if store.account != nil {
                Button("Settings", systemImage: "gearshape") { store.showSettings = true }
                    .accessibilityIdentifier("settings")
            } else {
                NavigationLink { OtsoServerSettingsView() } label: { Label("Settings", systemImage: "gearshape") }
                    .accessibilityIdentifier("settings")
            }
        }
    }
}

/// The archive on the paired Mac, or how to pair.
struct VaultTab: View {
    @Environment(AppStore.self) private var store
    let searchField: Bool

    var body: some View {
        Group {
            if store.otso.isConnected { ArchiveView(searchField: searchField) }
            else { VaultSetupView(title: "Vault") }
        }
        .toolbar { SettingsButton() }
    }
}

/// Search across the Vault, with the field at the bottom on iPhone.
struct SearchTab: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        if store.otso.isConnected { ArchiveView(searchField: true, searchOnly: true) }
        else { VaultSetupView(title: "Search") }
    }
}

/// Posts on the website, or how to sign in to one.
struct PublishTab: View {
    @Environment(AppStore.self) private var store
    let zoom: Namespace.ID

    var body: some View {
        if store.account != nil { HomeView(zoom: zoom) }
        else { SignInView().navigationTitle("Publish").navigationBarTitleDisplayMode(.inline).toolbar { SettingsButton() } }
    }
}

/// Before pairing: what the Vault is and how to connect it.
struct VaultSetupView: View {
    let title: String

    var body: some View {
        ContentUnavailableView {
            Label("Pair with otso", systemImage: "archivebox")
        } description: {
            Text("The Vault searches everything otso keeps on your Mac. Run otso pair there, then scan its code or paste the link it prints.")
        } actions: {
            NavigationLink("Pair with otso") { PairView() }
                .prominentAction()
                .accessibilityIdentifier("vault.pair")
        }
        .navigationTitle(title)
    }
}

/// On a wide window (iPad, the Mac) a list with what it opens beside it; on iPhone a stack.
struct Columns<Content: View>: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @ViewBuilder var content: Content

    var body: some View {
        if sizeClass == .regular {
            NavigationSplitView {
                content.navigationSplitViewColumnWidth(min: 320, ideal: 380, max: 480)
            } detail: {
                NavigationStack {
                    ContentUnavailableView("Nothing Selected", systemImage: "doc.text.magnifyingglass", description: Text("Choose something from the list to see it here."))
                }
            }
            .navigationSplitViewStyle(.balanced)
        } else {
            NavigationStack { content }
        }
    }
}
