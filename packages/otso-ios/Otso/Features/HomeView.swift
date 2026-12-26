import SwiftUI
import OtsoKit

/// The Drafts tab, with nothing but drafts, or the Posts tab, with the drafts above the site's posts.
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let tab: AppTab
    let zoom: Namespace.ID
    @State private var search = ""
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var deleting: Post?
    @State private var syndicating: Post?
    /// One kind of post, picked from the chips above the list.
    @State private var kind: PostKind?
    /// The tags picked to list drafts by. One that no draft has any more is let go (`Tags.active`).
    @State private var pickedTags: Set<String> = []
    @State private var tagging: Draft?

    private var drafts: [Draft] {
        let tags = activeTags
        return DraftOrder.arrange(store.drafts, by: store.draftSort).filter {
            (search.isEmpty || $0.displayTitle.localizedCaseInsensitiveContains(search)) && (kind == nil || $0.kind == kind) && Tags.matches($0.tags, tags)
        }
    }
    /// Every tag the drafts have, most used first.
    private var draftTags: [String] { Tags.ranked(store.drafts.flatMap { Tags.list($0.tags) }) }
    private var activeTags: Set<String> { pickedTags.isEmpty ? [] : Tags.active(pickedTags, in: draftTags) }
    private var allPosts: [Post] {
        let hidden = Set(store.preferences.hiddenKinds)
        // Drafts saved on the site come with its posts, and are listed with the drafts too.
        let tags = activeTags
        return store.library.search(search).filter { !hidden.contains($0.kind) && (!draftsOnly || $0.isDraft && Tags.matches($0.categories.joined(separator: ","), tags)) }
    }
    private var draftsOnly: Bool { tab == .drafts }
    private var onShow: Bool { store.tab == tab }
    /// Both tabs can list the same draft, and the composer zooms out of the one on show.
    private func source(_ id: String) -> String { onShow ? id : id + ".hidden" }
    private var posts: [Post] { kind.map { k in allPosts.filter { $0.kind == k } } ?? allPosts }
    /// The kinds in the list, the most used first, and ties in the order kinds are listed everywhere else.
    private var kinds: [(kind: PostKind, count: Int)] {
        let order = PostKind.allCases
        return Dictionary(grouping: allPosts, by: \.kind).map { (kind: $0.key, count: $0.value.count) }
            .sorted { $0.count != $1.count ? $0.count > $1.count : order.firstIndex(of: $0.kind)! < order.firstIndex(of: $1.kind)! }
    }

    var body: some View {
        let drafts = self.drafts, draftTags = self.draftTags, activeTags = self.activeTags
        List {
            // Kept while a kind is picked, so a search that narrows the kinds can't hide the way back to All.
            if !draftsOnly && (kinds.count > 1 || kind != nil) {
                Section {
                    KindChips(kinds: kinds, total: allPosts.count, selected: $kind)
                }
            }
            if !drafts.isEmpty || !activeTags.isEmpty {
                Section {
                    if !draftTags.isEmpty {
                        TagChips(tags: draftTags, picked: activeTags) { tag in
                            pickedTags = Tags.contains(activeTags, tag) ? activeTags.filter { $0.caseInsensitiveCompare(tag) != .orderedSame } : activeTags.union([tag])
                        }
                    }
                    if drafts.isEmpty { Text("No drafts match.").foregroundStyle(.secondary) }
                    ForEach(drafts) { draft in
                        Button { store.open(draft) } label: {
                            PostRow(symbol: draft.kind.symbol, title: draft.displayTitle, date: draft.modified, tags: Tags.list(draft.tags), photo: draft.attachments.first { !$0.isAudio }.map { Thumbnail.local($0.data) })
                        }
                        .zoomSource(source(draft.id.uuidString), in: zoom)
                        .swipeActions {
                            Button(role: .destructive) { store.remove(draft) } label: { Label("Delete", systemImage: "trash") }
                        }
                        .contextMenu {
                            Button { store.moveDraftToTop(draft.id) } label: { Label("Move to Top", systemImage: "arrow.up.to.line") }
                            Menu {
                                Button { tagging = draft } label: { Label("Edit Tags…", systemImage: "square.and.pencil") }
                                Divider()
                                ForEach(draftTags.prefix(12), id: \.self) { tag in
                                    Toggle(tag, isOn: Binding(
                                        get: { Tags.contains(Tags.list(draft.tags), tag) },
                                        set: { store.setTags(draft.id, $0 ? Tags.add(tag, to: draft.tags) : Tags.remove(tag, from: draft.tags)) }
                                    ))
                                }
                            } label: { Label("Tags", systemImage: "tag") }
                            Divider()
                            if let url = store.github.webURL(for: draft) {
                                Button { openURL(url) } label: { Label("Open on GitHub", systemImage: "arrow.up.right.square") }
                                Divider()
                            }
                            Button(role: .destructive) { store.remove(draft) } label: { Label("Delete", systemImage: "trash") }
                        }
                    }
                    // Hold a draft and drag it. Only the person's own order can be changed by hand.
                    .onMove(perform: store.draftSort == .custom ? { move(drafts, from: $0, to: $1) } : nil)
                } header: {
                    HStack {
                        if !draftsOnly { Text("Drafts") } // The Drafts tab's title says so already.
                        Spacer()
                        sortMenu
                    }
                } footer: {
                    backup
                }
            }
            ForEach(draftsOnly ? (posts.isEmpty ? [] : [PostGroup(title: "On Your Site", posts: posts)]) : PostGroup.make(posts)) { group in
                Section(group.title) {
                    ForEach(group.posts) { post in
                        Button { open(post) } label: {
                            PostRow(symbol: post.kind.symbol, title: post.displayTitle, date: post.published, status: post.isDraft ? "Draft" : post.citeName.flatMap { $0 == post.displayTitle || post.displayTitle.hasPrefix($0) ? nil : $0 }, photo: post.photo.map(Thumbnail.remote), loading: store.opening == post.id)
                        }
                        .task(id: post.id) { await store.describe(post) }
                        .zoomSource(source(post.id), in: zoom)
                        .swipeActions {
                            Button { deleting = post } label: { Label("Delete", systemImage: "trash") }.tint(.red)
                            if post.kind.isEditable {
                                Button { Task { await store.edit(post) } } label: { Label("Edit", systemImage: "pencil") }.tint(.accentColor)
                            }
                            Button { openURL(post.url) } label: { Label("See on Web", systemImage: "globe") }.tint(.gray)
                        }
                        .contextMenu {
                            if post.kind.isEditable {
                                Button { Task { await store.edit(post) } } label: { Label("Edit", systemImage: "pencil") }
                            }
                            Button { openURL(post.url) } label: { Label("See on Web", systemImage: "globe") }
                            ForEach(post.syndicatedCopies) { copy in
                                Button { openURL(copy.url) } label: { Label("Open on \(copy.service)", systemImage: "arrow.up.right.square") }
                            }
                            if !store.syndicationTargets(for: post).isEmpty {
                                Button { syndicating = post } label: { Label("Syndicate…", systemImage: "paperplane") }
                            }
                            ShareLink(item: post.url) { Label("Share", systemImage: "square.and.arrow.up") }
                            Button { UIPasteboard.general.url = post.url } label: { Label("Copy Link", systemImage: "link") }
                            Divider()
                            Button(role: .destructive) { deleting = post } label: { Label("Delete", systemImage: "trash") }
                        }
                    }
                }
            }
        }
        .animation(.snappy, value: drafts.map(\.id))
        .animation(.snappy, value: store.library.posts.map(\.id))
        .overlay {
            if draftsOnly && store.drafts.isEmpty && !store.library.posts.contains(where: \.isDraft) {
                ContentUnavailableView("No Drafts", systemImage: "pencil.and.scribble", description: Text("Anything you start and don’t publish waits here."))
            } else if store.drafts.isEmpty && store.library.posts.isEmpty {
                if store.syncing { ProgressView() } // Until the first page arrives.
                else if store.syncEnabled == true { ContentUnavailableView("No Posts", systemImage: "square.and.pencil") }
                else {
                    ContentUnavailableView {
                        Label("No Posts", systemImage: "square.and.pencil")
                    } description: {
                        Text("Sync to browse, search and edit your posts here.")
                    } actions: {
                        Button("Sync Posts") { store.setSync(true) }.prominentAction()
                    }
                }
            } else if drafts.isEmpty && activeTags.isEmpty && posts.isEmpty {
                ContentUnavailableView.search(text: search)
            }
        }
        .navigationTitle(draftsOnly ? "Drafts" : store.account?.me.host ?? "Posts")
        // How far the posts have synced has no place among drafts.
        .syncStatus(draftsOnly ? nil : store.syncProgress)
        // Inside a tab, keep the field under the title: the bottom of the screen is the tab bar's.
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always))
        .refreshable { store.reloadDrafts(); await store.refresh(asking: !draftsOnly) }
        .alert("Sync Your Posts?", isPresented: Binding(get: { store.askingToSync && onShow }, set: { store.askingToSync = $0 })) {
            Button("Not Now", role: .cancel) { if store.syncEnabled == nil { store.setSync(false) } }
            Button("Sync") { store.setSync(true) }
        } message: {
            Text("Keep a copy on this \(Device.name) to browse, search and edit your posts.")
        }
        .toolbar { toolbar }
        .confirmationDialog("Delete Post", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { post in
            Button("Delete", role: .destructive) { Task { await store.delete(post) } }
        } message: { post in
            Text(post.displayTitle)
        }
        // The Drafts tab is always there, so it alone answers for both.
        .sensoryFeedback(.success, trigger: store.receipts.count) { old, new in draftsOnly && new > old }
        .sensoryFeedback(.success, trigger: store.syndicated) { _, _ in draftsOnly }
        .sheet(item: $syndicating) { post in SyndicateSheet(post: post) }
        .sheet(item: $tagging) { draft in TagsSheet(draft: draft) }
    }

    private var sortMenu: some View {
        Menu {
            Picker("Sort Drafts", selection: Binding(get: { store.draftSort }, set: { store.draftSort = $0 })) {
                ForEach(DraftSort.allCases) { Label($0.title, systemImage: $0.symbol).tag($0) }
            }
        } label: {
            Label("Sort Drafts", systemImage: store.draftSort.symbol).labelStyle(.iconOnly).font(.body)
        }
        .textCase(nil)
        .accessibilityValue(store.draftSort.title)
        .accessibilityIdentifier("drafts.sort")
    }

    /// A draft was dragged to a new place among the `shown` ones, which a search or tags may have narrowed.
    private func move(_ shown: [Draft], from: IndexSet, to: Int) {
        guard let first = from.first, shown.indices.contains(first) else { return }
        let id = shown[first].id
        var ids = shown.map(\.id)
        ids.move(fromOffsets: from, toOffset: to)
        guard ids != shown.map(\.id), let at = ids.firstIndex(of: id) else { return }
        store.moveDraft(id, above: at > 0 ? ids[at - 1] : nil, below: at + 1 < ids.count ? ids[at + 1] : nil)
    }

    /// Where drafts are synced or backed up, under the Drafts. The device's own GitHub sync rests while the hub is on.
    @ViewBuilder private var backup: some View {
        let hub = store.hub
        let github = store.github
        if hub.isOn {
            Group {
                if hub.syncing { Label("Syncing with your drafts hub…", systemImage: "arrow.triangle.2.circlepath") }
                else if let problem = hub.problem { Label("Not synced: \(problem)", systemImage: "exclamationmark.icloud").foregroundStyle(.orange) }
                else if let synced = hub.synced { Label("Synced with your drafts hub \(synced.formatted(.relative(presentation: .named)))", systemImage: "checkmark.icloud") }
                else { Label("Not synced with your drafts hub yet", systemImage: "icloud") }
            }
            .accessibilityIdentifier("drafts.backup")
        } else if github.isOn {
            Group {
                if github.syncing { Label("Syncing with GitHub…", systemImage: "arrow.triangle.2.circlepath") }
                else if let problem = github.problem { Label("Not synced: \(problem)", systemImage: "exclamationmark.icloud").foregroundStyle(.orange) }
                else if let synced = github.synced { Label("Synced with GitHub \(synced.formatted(.relative(presentation: .named)))", systemImage: "checkmark.icloud") }
                else { Label("Synced with GitHub", systemImage: "checkmark.icloud") }
            }
            .accessibilityIdentifier("drafts.backup")
        } else {
            Text("Drafts stay on this \(Device.name). Back them up to GitHub in Settings.")
        }
    }

    /// Editable posts open in the composer. Others open on the site.
    private func open(_ post: Post) {
        if post.kind.isEditable { Task { await store.edit(post) } } else { openURL(post.url) }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        SettingsButton()
        // On an iPhone with iOS 26, New Post is in the glass bar above the tabs instead.
        if !showsActionBar(sizeClass) {
            if #available(iOS 26.0, *) {
                ToolbarItem(placement: .primaryAction) { ComposeMenu() }
                    .matchedTransitionSource(id: source(AppStore.composeSource), in: zoom)
            } else {
                ToolbarItem(placement: .primaryAction) { ComposeMenu().zoomSource(source(AppStore.composeSource), in: zoom) }
            }
        }
    }
}

extension View {
    /// Sync progress under the title, where it stays put while the list scrolls. A slim bar before iOS 26.
    @ViewBuilder func syncStatus(_ progress: AppStore.SyncProgress?) -> some View {
        if #available(iOS 26.0, *) {
            navigationSubtitle(progress.map(SyncBar.text) ?? "")
        } else {
            safeAreaInset(edge: .top, spacing: 0) {
                if let progress, progress.count > 0 { SyncBar(progress: progress).transition(.opacity) }
            }
            .animation(.snappy, value: progress == nil)
        }
    }
}

/// A slim bar while posts download, so the list stays usable.
private struct SyncBar: View {
    let progress: AppStore.SyncProgress

    static func text(_ progress: AppStore.SyncProgress) -> String {
        if let fraction = progress.fraction { return "Syncing \(fraction.formatted(.percent.precision(.fractionLength(0))))" }
        return progress.count == 0 ? "Syncing" : "Syncing \(progress.count.formatted()) Posts"
    }

    var body: some View {
        HStack(spacing: 10) {
            if let fraction = progress.fraction {
                ProgressView(value: fraction).animation(.snappy, value: fraction)
            } else {
                ProgressView().controlSize(.mini)
                Spacer(minLength: 0)
            }
            Text("\(progress.count) Posts").monospacedDigit().contentTransition(.numericText())
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 20)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(SyncBar.text(progress))
    }
}

/// Posts by when they were published: Today, Yesterday, This Week, then each month.
struct PostGroup: Identifiable {
    var title: String
    var posts: [Post]
    var id: String { title }

    static func make(_ posts: [Post], now: Date = Date(), calendar: Calendar = .current) -> [PostGroup] {
        var out: [PostGroup] = []
        for post in posts {
            let title = Self.title(post.published, now: now, calendar: calendar)
            if out.last?.title == title { out[out.count - 1].posts.append(post) }
            else if let i = out.firstIndex(where: { $0.title == title }) { out[i].posts.append(post) }
            else { out.append(PostGroup(title: title, posts: [post])) }
        }
        return out
    }

    static func title(_ date: Date?, now: Date, calendar: Calendar) -> String {
        guard let date else { return "Undated" }
        if calendar.isDate(date, inSameDayAs: now) { return "Today" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: y) { return "Yesterday" }
        if let week = calendar.date(byAdding: .day, value: -7, to: calendar.startOfDay(for: now)), date >= week, date <= now { return "This Week" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return date.formatted(sameYear ? .dateTime.month(.wide) : .dateTime.month(.wide).year())
    }
}

/// One chip per kind of post; tap one to see only that kind.
private struct KindChips: View {
    let kinds: [(kind: PostKind, count: Int)]
    let total: Int
    @Binding var selected: PostKind?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("All", symbol: nil, count: total, on: selected == nil) { selected = nil }
                    .accessibilityIdentifier("posts.kind.all")
                ForEach(kinds, id: \.kind) { item in
                    chip(item.kind.title, symbol: item.kind.symbol, count: item.count, on: selected == item.kind) {
                        selected = selected == item.kind ? nil : item.kind
                    }
                    .accessibilityIdentifier("posts.kind.\(item.kind.rawValue)")
                }
            }
            .padding(.vertical, 2)
        }
        .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
        .sensoryFeedback(.selection, trigger: selected)
    }

    @ViewBuilder private func chip(_ title: String, symbol: String?, count: Int, on: Bool, action: @escaping () -> Void) -> some View {
        let label = HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).imageScale(.small) }
            Text(title)
            Text(count.formatted()).foregroundStyle(on ? Color.primary : Color.secondary)
        }
        if on {
            Button(action: action) { label }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.small)
                .accessibilityAddTraits(.isSelected)
        } else {
            Button(action: action) { label }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(.secondary)
        }
    }
}

/// The tags drafts have, most used first. Tap some to list only the drafts with all of them.
private struct TagChips: View {
    let tags: [String]
    let picked: Set<String>
    let tap: (String) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(tags, id: \.self) { tag in
                    if Tags.contains(picked, tag) {
                        Button { tap(tag) } label: { Label(tag, systemImage: "checkmark") }.buttonStyle(.borderedProminent)
                            .accessibilityAddTraits(.isSelected)
                            .accessibilityIdentifier("drafts.tag.\(tag)")
                    } else {
                        Button { tap(tag) } label: { Label(tag, systemImage: "number") }.buttonStyle(.bordered).tint(.secondary)
                            .accessibilityIdentifier("drafts.tag.\(tag)")
                    }
                }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.small)
            .padding(.vertical, 2)
        }
        .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
        .sensoryFeedback(.selection, trigger: picked)
    }
}

private extension DraftSort {
    var symbol: String {
        switch self {
        case .updated: "clock"
        case .alphabetical: "textformat"
        case .custom: "line.3.horizontal"
        }
    }
}

enum Thumbnail {
    case local(Data)
    case remote(URL)
}

private struct PostRow: View {
    let symbol: String
    let title: String
    let date: Date?
    var status: String?
    var tags: [String] = []
    var photo: Thumbnail?
    var loading = false

    var body: some View {
        // Explicit Colors: inside a List Button, hierarchical .primary resolves to the tint.
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.body)
                .foregroundStyle(.tint)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).lineLimit(2).foregroundStyle(Color.primary)
                HStack(spacing: 4) {
                    if let status { Text(status) }
                    if status != nil && date != nil { Text("·") }
                    if let date { Text(date, format: .relative(presentation: .named)) }
                    if !tags.isEmpty { Text(tags.map { "#" + $0 }.joined(separator: " ")).lineLimit(1) }
                }
                .font(.footnote)
                .foregroundStyle(Color.secondary)
            }
            Spacer(minLength: 0)
            if loading {
                ProgressView()
            } else if let photo {
                PhotoView(photo: photo)
                    .frame(width: 48, height: 48)
                    .clipShape(.rect(cornerRadius: 8))
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

private struct PhotoView: View {
    let photo: Thumbnail
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color(uiColor: .tertiarySystemFill)
            switch photo {
            case .remote(let url):
                AsyncImage(url: url, transaction: Transaction(animation: .snappy)) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() }
                }
            case .local:
                if let image { Image(uiImage: image).resizable().scaledToFill() }
            }
        }
        .task {
            guard case .local(let data) = photo else { return }
            image = await Task.detached { UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 144, height: 144)) }.value
        }
    }
}

/// Sends a published post to more networks, with one text for all of them or one for each,
/// or as a thread when the site can send one.
private struct SyndicateSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let post: Post
    @State private var chosen: Set<String> = []
    /// One text for every network while linked.
    @State private var linked = true
    @State private var texts: [String: String] = [:]
    /// The posts of a thread, shared by every network. Empty when sending one post.
    @State private var parts: [String] = []
    @State private var sending = false

    private struct Destination: Identifiable {
        var target: SyndicationTarget
        var service: SocialService
        var id: String { target.uid }
    }
    private var targets: [SyndicationTarget] { store.syndicationTargets(for: post) }
    private var picked: [SyndicationTarget] { targets.filter { chosen.contains($0.uid) } }
    /// Chosen targets on networks Otso can write for. Others use the server's own text.
    private var social: [Destination] { picked.compactMap { t in SocialService(t).map { Destination(target: t, service: $0) } } }
    private var shared: Bool { (linked || threaded) && social.count > 1 }
    private var editors: [Destination] { shared ? Array(social.prefix(1)) : social }
    private var support: ThreadSupport? { store.config.thread }
    private var threaded: Bool { !parts.isEmpty }

    private func limit(_ service: SocialService) -> Int { support?.limit(for: service) ?? service.limit }
    private func fitsAll(_ text: String) -> Bool { social.allSatisfy { SocialText.count(text, for: $0.service) <= limit($0.service) } }

    private var invalid: Bool {
        if threaded {
            return parts.count > (support?.maxPosts ?? 1) || parts.contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !fitsAll($0) }
        }
        return social.contains { d in
            let text = texts[d.target.uid] ?? ""
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || SocialText.count(text, for: d.service) > limit(d.service)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(post.displayTitle).font(.headline).lineLimit(2)
                    chips
                    if threaded, let first = social.first { thread(first.service) } else { singles }
                }
                .padding()
            }
            .navigationTitle("Syndicate")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Post") { send() }
                        .disabled(sending || picked.isEmpty || invalid)
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    if support != nil && !social.isEmpty {
                        Button(threaded ? "Single Post" : "Thread", systemImage: threaded ? "text.alignleft" : "text.line.first.and.arrowtriangle.forward") { toggleThread() }
                            .labelStyle(.titleAndIcon)
                    }
                    Spacer()
                    if social.count > 1 && !threaded {
                        Button(linked ? "Edit Separately" : "Use One Text", systemImage: linked ? "link" : "link.badge.plus") { toggleLinked() }
                            .labelStyle(.titleAndIcon)
                    }
                }
            }
            .animation(.snappy, value: chosen)
            .animation(.snappy, value: linked)
            .animation(.snappy, value: parts.count)
        }
        .onAppear(perform: start)
        .task { await store.refreshFollows(for: SocialService.allCases) }
    }

    @ViewBuilder private var singles: some View {
        ForEach(editors) { editor in
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(shared ? social.map { $0.target.name }.joined(separator: " & ") : editor.target.name)
                    Spacer()
                    counts(texts[editor.target.uid] ?? "", for: shared ? social : [editor])
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                MentionEditor(text: binding(editor.target.uid), service: editor.service, follows: store.follows.accounts)
            }
        }
    }

    /// Each post of the thread, with its count against the tightest network chosen.
    private func thread(_ service: SocialService) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(parts.indices, id: \.self) { index in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("\(index + 1) of \(parts.count)")
                        Spacer()
                        counts(parts[index], for: social)
                        Menu {
                            if index > 0 {
                                Button("Join with Previous", systemImage: "arrow.up.to.line") { join(index) }
                            }
                            Button("Insert Post After", systemImage: "plus") { parts.insert("", at: index + 1) }
                            if parts.count > 2 {
                                Button("Delete", systemImage: "trash", role: .destructive) { parts.remove(at: index) }
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle").imageScale(.large)
                        }
                        .accessibilityLabel("Post \(index + 1) Actions")
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    MentionEditor(text: partBinding(index), service: service, follows: store.follows.accounts)
                }
            }
            HStack {
                Button("Add Post", systemImage: "plus") { parts.append("") }
                    .disabled(parts.count >= (support?.maxPosts ?? 1))
                Spacer()
                Button("Split Again", systemImage: "arrow.triangle.2.circlepath") { parts = split(parts.joined(separator: "\n\n"), linking: false) }
            }
            .font(.subheadline)
            if parts.count > (support?.maxPosts ?? 1) {
                Text("A thread can have \(support?.maxPosts ?? 1) posts.").font(.footnote).foregroundStyle(.red)
            }
        }
    }

    private var chips: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(targets) { target in
                    let isOn = chosen.contains(target.uid)
                    Button {
                        if isOn { chosen.remove(target.uid) } else { chosen.insert(target.uid); fill(target) }
                    } label: {
                        Label(target.name, systemImage: isOn ? "checkmark" : "plus")
                            .font(.subheadline.weight(.medium))
                            .contentTransition(.symbolEffect(.replace))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .foregroundStyle(isOn ? Color(uiColor: .systemBackground) : Color.primary)
                            .background(isOn ? AnyShapeStyle(.tint) : AnyShapeStyle(.fill.tertiary), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .sensoryFeedback(.selection, trigger: chosen)
    }

    /// A shared text shows the count of the network it is closest to outgrowing.
    private func counts(_ text: String, for list: [Destination]) -> some View {
        let tightest = list.max { a, b in
            Double(SocialText.count(text, for: a.service)) / Double(limit(a.service)) < Double(SocialText.count(text, for: b.service)) / Double(limit(b.service))
        }
        let count = tightest.map { SocialText.count(text, for: $0.service) } ?? 0
        let most = tightest.map { limit($0.service) } ?? 0
        return Text("\(count)/\(most)")
            .monospacedDigit()
            .foregroundStyle(count > most ? Color.red : Color.secondary)
            .contentTransition(.numericText())
    }

    private func binding(_ uid: String) -> Binding<String> {
        Binding(get: { texts[uid] ?? "" }, set: { value in
            texts[uid] = value
            if shared { for item in social { texts[item.target.uid] = value } }
        })
    }

    private func partBinding(_ index: Int) -> Binding<String> {
        Binding(get: { parts.indices.contains(index) ? parts[index] : "" }, set: { if parts.indices.contains(index) { parts[index] = $0 } })
    }

    private var defaultService: SocialService {
        targets.compactMap { SocialService($0) }.min { limit($0) < limit($1) } ?? .bluesky
    }

    /// Every target starts chosen. A thread saved on the post opens as a thread; otherwise the shorter network's text is shared by all.
    private func start() {
        guard chosen.isEmpty else { return }
        chosen = Set(targets.map(\.uid))
        let text = SocialText.defaultText(title: post.name, text: post.text, url: post.url, service: defaultService)
        for target in targets where SocialService(target) != nil { texts[target.uid] = text }
        if support != nil, let saved = post.thread, saved.count > 1 { parts = saved }
    }

    private func fill(_ target: SyndicationTarget) {
        guard let service = SocialService(target) else { return }
        if linked, let other = social.first(where: { $0.target.uid != target.uid }) { texts[target.uid] = texts[other.target.uid]; return }
        if (texts[target.uid] ?? "").isEmpty { texts[target.uid] = SocialText.defaultText(title: post.name, text: post.text, url: post.url, service: service) }
    }

    private func toggleLinked() {
        linked.toggle()
        if linked, let first = social.first { for item in social { texts[item.target.uid] = texts[first.target.uid] } }
    }

    /// Splits text into posts that fit every chosen network. The link back ends the thread.
    private func split(_ text: String, linking: Bool) -> [String] {
        var posts = ThreadSplitter.split(text, link: linking ? post.url.absoluteString : nil, fits: fitsAll)
        while posts.count < 2 { posts.append("") }
        return posts
    }

    private func toggleThread() {
        if threaded {
            let text = parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
            for item in social { texts[item.target.uid] = text }
            parts = []
            return
        }
        guard let first = social.first else { return }
        let current = texts[first.target.uid] ?? ""
        // The suggested text was shortened to fit one post, so a thread starts from the whole post instead.
        let suggested = SocialText.defaultText(title: post.name, text: post.text, url: post.url, service: first.service)
        let source = [post.name, post.text].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        parts = current == suggested || current.isEmpty ? split(source, linking: true) : split(current, linking: false)
        linked = true
    }

    private func join(_ index: Int) {
        guard index > 0, parts.indices.contains(index) else { return }
        let joined = [parts[index - 1], parts[index]].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        parts[index - 1] = joined
        parts.remove(at: index)
        if parts.count < 2 { parts.append("") }
    }

    private func send() {
        sending = true
        let written = Dictionary(uniqueKeysWithValues: social.map { ($0.target.uid, texts[$0.target.uid] ?? "") })
        let thread = threaded ? parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } : nil
        Task {
            if await store.syndicate(post, to: picked, texts: written, thread: thread) { dismiss() }
            sending = false
        }
    }
}
