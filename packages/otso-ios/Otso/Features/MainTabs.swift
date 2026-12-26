import SwiftUI
import OtsoKit

/// The website's drafts and its posts, the archive on the paired Mac, and search.
enum AppTab: Hashable { case drafts, posts, vault, search }

/// Drafts, Posts and Vault, plus search: a Liquid Glass tab bar on iPhone, a sidebar on iPad and the Mac.
/// The website and the Vault each work on their own; one that isn't set up yet shows how to add it.
struct MainTabs: View {
    @Environment(AppStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass
    let zoom: Namespace.ID

    var body: some View {
        @Bindable var store = store
        tabs
            .sheet(isPresented: $store.capturing) { CaptureView().environment(store) }
            // Open on the drafts, or on the Vault when only that half is set up: without a website there is no Drafts tab.
            .onAppear { if store.account == nil && store.otso.isConnected { store.tab = .vault } }
            .onChange(of: store.account?.me) { _, me in
                if me != nil { store.tab = .drafts } else if store.tab == .drafts { store.tab = .vault }
            }
            // Show what was just set up.
            .onChange(of: store.otso.isConnected) { _, paired in if paired { store.tab = .vault } }
    }

    @ViewBuilder private var tabs: some View {
        @Bindable var store = store
        if #available(iOS 18.0, *) {
            TabView(selection: $store.tab) {
                if store.account != nil {
                    Tab("Drafts", systemImage: "pencil.and.scribble", value: AppTab.drafts) {
                        NavigationStack { HomeView(tab: .drafts, zoom: zoom) }
                    }
                }
                Tab("Posts", systemImage: "newspaper", value: AppTab.posts) {
                    NavigationStack { PostsTab(zoom: zoom) }
                }
                Tab("Vault", systemImage: "archivebox", value: AppTab.vault) {
                    Columns { VaultTab(searchField: false) }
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
                if store.account != nil {
                    NavigationStack { HomeView(tab: .drafts, zoom: zoom) }
                        .tabItem { Label("Drafts", systemImage: "pencil.and.scribble") }
                        .tag(AppTab.drafts)
                }
                NavigationStack { PostsTab(zoom: zoom) }
                    .tabItem { Label("Posts", systemImage: "newspaper") }
                    .tag(AppTab.posts)
                NavigationStack { VaultTab(searchField: true) }
                    .tabItem { Label("Vault", systemImage: "archivebox") }
                    .tag(AppTab.vault)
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

/// The main action of the tab on show: write a post in Drafts and Posts, capture in the Vault.
/// When that half isn't set up, the other half's action stands in.
@available(iOS 26.0, *)
private struct ActionBar: View {
    @Environment(AppStore.self) private var store
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    private var publishes: Bool {
        let canPublish = store.account != nil, canCapture = store.otso.canCapture
        return store.tab == .drafts || store.tab == .posts ? canPublish || !canCapture : !canCapture && canPublish
    }

    var body: some View {
        HStack(spacing: 4) {
            if publishes {
                ComposeMenu(title: "New \(store.preferences.newKind.title)")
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

/// New Post: tap for the first post type, touch and hold to choose one, with the less common ones under More.
struct ComposeMenu: View {
    @Environment(AppStore.self) private var store
    var title = "New Post"

    var body: some View {
        Menu {
            let kinds = store.preferences.menuKinds()
            ForEach(kinds.first, content: button)
            if !kinds.more.isEmpty {
                Menu { ForEach(kinds.more, content: button) } label: { Label("More", systemImage: "ellipsis") }
            }
            Divider()
            Button { store.composeVoiceNote() } label: { Label("Voice Note", systemImage: "mic") }
            Button { store.askingToEditURL = true } label: { Label("Edit Post…", systemImage: "pencil.line") }
        } label: {
            Label(title, systemImage: "square.and.pencil")
        } primaryAction: {
            store.compose(store.preferences.newKind)
        }
        .accessibilityIdentifier("compose")
    }

    private func button(_ kind: PostKind) -> some View {
        Button { store.compose(kind) } label: { Label(kind.title, systemImage: kind.symbol) }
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
struct PostsTab: View {
    @Environment(AppStore.self) private var store
    let zoom: Namespace.ID

    var body: some View {
        if store.account != nil { HomeView(tab: .posts, zoom: zoom) }
        else { SignInView().navigationTitle("Posts").navigationBarTitleDisplayMode(.inline).toolbar { SettingsButton() } }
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
