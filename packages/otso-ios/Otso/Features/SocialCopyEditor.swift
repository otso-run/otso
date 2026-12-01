import SwiftUI
import OtsoKit

/// A chosen syndication target on a network whose characters Otso counts.
struct SocialDestination: Identifiable, Equatable {
    var target: SyndicationTarget
    var service: SocialService
    var id: String { target.uid }

    /// The chosen targets that post to Bluesky or Mastodon, in the server's order.
    static func chosen(_ uids: [String], in targets: [SyndicationTarget]) -> [SocialDestination] {
        targets.filter { uids.contains($0.uid) }.compactMap { target in SocialService(target).map { SocialDestination(target: target, service: $0) } }
    }
}

/// How a new post's social text is counted: each network's limit, and the link back the server adds.
struct SocialCounter {
    var support: ThreadSupport?
    /// An address as long as the post's will likely be.
    var link: String

    func limit(_ service: SocialService) -> Int { support?.limit(for: service) ?? service.limit }

    /// The count on the network the text is closest to outgrowing, with that network's limit.
    func tightest(_ text: String, linking: Bool, in list: [SocialDestination]) -> (count: Int, limit: Int) {
        let pairs = list.map { (count: SocialText.count(text, for: $0.service, linking: linking ? link : nil), limit: limit($0.service)) }
        return pairs.max { Double($0.count) / Double($0.limit) < Double($1.count) / Double($1.limit) } ?? (0, 0)
    }

    func fits(_ text: String, linking: Bool = false, in list: [SocialDestination]) -> Bool {
        let tight = tightest(text, linking: linking, in: list)
        return tight.count <= tight.limit
    }

    /// What the server's own text would count on one network, before it shortens it.
    func defaultCount(_ draft: Draft, for service: SocialService) -> Int {
        let source = draft.socialSource
        return SocialText.defaultCount(title: source.title, text: source.text, link: link, for: service)
    }
}

/// Under the composer's syndication chips: live counts for each network, and the way into writing the text.
struct SocialCopySummary: View {
    let draft: Draft
    let destinations: [SocialDestination]
    let counter: SocialCounter
    /// Nil when the server can't take written text, so only the counts show.
    var edit: (() -> Void)?

    private var copy: SocialCopy { draft.socialCopy ?? SocialCopy() }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                ForEach(destinations) { destination in
                    let (count, limit) = numbers(destination)
                    HStack(spacing: 4) {
                        Text(destination.target.name).foregroundStyle(.secondary)
                        Text("\(count)/\(limit)")
                            .monospacedDigit()
                            .foregroundStyle(count > limit ? (copy.isEmpty ? Color.orange : Color.red) : Color.secondary)
                            .contentTransition(.numericText())
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(destination.target.name), \(count) of \(limit) characters")
                }
                Spacer(minLength: 0)
                if let edit {
                    Button(copy.isEmpty ? (shortened ? "Write Thread" : "Customize") : "Edit", action: edit)
                        .font(.subheadline.weight(.medium))
                        .accessibilityIdentifier("composer.socialText")
                }
            }
            .font(.footnote)
            if let note {
                Text(note).font(.caption).foregroundStyle(.secondary).transition(.opacity)
            }
        }
        .animation(.snappy, value: shortened)
    }

    /// The default text runs over on some network, so the server will shorten it.
    private var shortened: Bool {
        destinations.contains { counter.defaultCount(draft, for: $0.service) > counter.limit($0.service) }
    }

    private var note: String? {
        if !copy.isEmpty {
            if copy.separate { return "Written for each network." }
            if let posts = SocialCopy.written(copy.shared), posts.count > 1 { return "A thread of \(posts.count) posts." }
            return "Your own text."
        }
        return shortened ? "Too long for one post: it will be shortened with a link back, or write a thread." : nil
    }

    /// The default text's count, or the longest written post's, against the network's limit.
    private func numbers(_ destination: SocialDestination) -> (Int, Int) {
        let limit = counter.limit(destination.service)
        guard let posts = SocialCopy.written(copy.posts(for: destination.id)) else { return (counter.defaultCount(draft, for: destination.service), limit) }
        let linking = copy.linkBack && counter.support?.linkPlaceholder != nil
        let counts = posts.indices.map { SocialText.count(posts[$0], for: destination.service, linking: linking && $0 == posts.count - 1 ? counter.link : nil) }
        return (counts.max() ?? 0, limit)
    }
}

/// Writes a new post's text for Bluesky and Mastodon: one text or one for each, as a single post or a thread.
struct SocialCopySheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var draft: Draft
    let destinations: [SocialDestination]
    let counter: SocialCounter
    @State private var copy = SocialCopy()
    @State private var loaded = false

    private struct EditorGroup: Identifiable {
        /// The target's uid, or nil for the text every network shares.
        var uid: String?
        var destinations: [SocialDestination]
        var id: String { uid ?? "shared" }
    }

    private var support: ThreadSupport? { counter.support }
    private var maxPosts: Int { support?.maxPosts ?? 20 }
    private var linking: Bool { copy.linkBack && support?.linkPlaceholder != nil }
    private var canSeparate: Bool { destinations.count > 1 && support?.separates(destinations.map(\.id)) == true }
    /// Text already written for each network stays that way even when only one of them is still chosen,
    /// so the editor shows the text that will actually be sent.
    private var separate: Bool { copy.separate && support?.separates(destinations.map(\.id)) == true }
    private var groups: [EditorGroup] {
        separate ? destinations.map { EditorGroup(uid: $0.id, destinations: [$0]) } : [EditorGroup(uid: nil, destinations: destinations)]
    }
    private var source: String {
        let parts = draft.socialSource
        return [parts.title, parts.text].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    private var invalid: Bool {
        groups.contains { group in
            guard let posts = SocialCopy.written(posts(group.uid)) else { return false }
            return posts.count > maxPosts || posts.indices.contains { index in
                posts[index].isEmpty || !counter.fits(posts[index], linking: linking && index == posts.count - 1, in: group.destinations)
            }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text(explanation).font(.footnote).foregroundStyle(.secondary)
                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 8) {
                            if group.uid != nil || destinations.count > 1 {
                                Text(group.destinations.map(\.target.name).joined(separator: " & "))
                                    .font(.subheadline.weight(.semibold))
                            }
                            ThreadEditor(posts: binding(group.uid), destinations: group.destinations, counter: counter, linking: linking,
                                         maxPosts: maxPosts, follows: store.follows.accounts, source: source)
                        }
                    }
                }
                .padding()
                .frame(maxWidth: 700, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            // The bottom bar's buttons float over the content; keep the last post clear of them.
            .contentMargins(.bottom, 80, for: .scrollContent)
            .navigationTitle("Social Text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { save() }.disabled(invalid).accessibilityIdentifier("socialText.done")
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    if canSeparate || separate {
                        Button(separate ? "Use One Text" : "Edit Separately", systemImage: separate ? "link" : "rectangle.split.2x1") { toggleSeparate() }
                            .labelStyle(.titleAndIcon)
                    }
                    Spacer()
                    Menu {
                        if support?.linkPlaceholder != nil {
                            Toggle("End with a Link to the Post", systemImage: "link", isOn: $copy.linkBack)
                        }
                        Button("Use Your Post’s Text", systemImage: "arrow.uturn.backward", role: .destructive) { copy = SocialCopy() }
                            .disabled(copy.isEmpty)
                    } label: {
                        Label("Options", systemImage: "ellipsis.circle")
                    }
                }
            }
            .animation(.snappy, value: copy.separate)
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            copy = draft.socialCopy ?? SocialCopy()
        }
        .task { await store.refreshFollows(for: destinations.map(\.service)) }
        // Swiping the sheet away would lose what was written; Cancel still does that on purpose.
        .interactiveDismissDisabled(loaded && copy != (draft.socialCopy ?? SocialCopy()))
    }

    private var explanation: String {
        let link = support?.linkPlaceholder == nil ? "" : " Your site adds the link back when it posts."
        return "Leave this empty and your site writes the text: your post, shortened to fit, with a link back. Write here to say something else, or split it into a thread." + link
    }

    private func posts(_ uid: String?) -> [String] { uid.map { copy.posts(for: $0) } ?? copy.shared }

    private func binding(_ uid: String?) -> Binding<[String]> {
        Binding(get: { let posts = posts(uid); return posts.isEmpty ? [""] : posts },
                set: { copy.set($0, for: uid) })
    }

    /// Both ways, every network starts from the text that was showing.
    private func toggleSeparate() {
        if separate {
            copy.shared = destinations.lazy.compactMap { copy.targets[$0.id] }.first { SocialCopy.written($0) != nil } ?? []
            copy.separate = false
        } else {
            for destination in destinations { copy.targets[destination.id] = copy.shared }
            copy.separate = true
        }
    }

    private func save() {
        // Empty posts at the end of a thread are dropped rather than refused.
        var saved = copy
        // What was edited is what gets sent: if the server can't take each network's own text, the shared text is used.
        saved.separate = separate
        func tidy(_ posts: [String]) -> [String] {
            var posts = posts
            while let last = posts.last, posts.count > 1, last.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { posts.removeLast() }
            return posts
        }
        saved.shared = tidy(saved.shared)
        saved.targets = saved.targets.mapValues(tidy)
        draft.socialCopy = saved.isEmpty ? nil : saved
        dismiss()
    }
}

/// The posts of one thread, each with its count against the tightest network it goes to.
struct ThreadEditor: View {
    @Binding var posts: [String]
    let destinations: [SocialDestination]
    let counter: SocialCounter
    /// Whether the server ends the last post with a link back, so its room is counted.
    let linking: Bool
    let maxPosts: Int
    let follows: [FollowedAccount]
    /// The post's own text, to start from or to thread.
    let source: String

    private var service: SocialService { destinations.first?.service ?? .bluesky }
    private var empty: Bool { SocialCopy.written(posts) == nil }
    private func fits(_ index: Int) -> Bool { counter.fits(posts[index], linking: linking && index == posts.count - 1, in: destinations) }
    private var over: Bool { posts.indices.contains { !fits($0) } }
    /// The whole post doesn't fit in one, so it can start as a thread.
    private var threadable: Bool { posts.count == 1 && !source.isEmpty && !counter.fits(source, linking: linking, in: destinations) }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(posts.indices, id: \.self) { index in post(index) }
            HStack(spacing: 16) {
                Button("Add Post", systemImage: "plus") { posts.append("") }
                    .disabled(posts.count >= maxPosts || (posts.last ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Spacer()
                if empty && !source.isEmpty {
                    Button(threadable ? "Thread Your Post" : "Start from Your Post", systemImage: "text.quote") {
                        posts = threadable ? split(source) : [source]
                    }
                } else if over || threadable {
                    Button("Split into Posts", systemImage: "text.line.first.and.arrowtriangle.forward") {
                        posts = split(posts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n"))
                    }
                }
            }
            .font(.subheadline)
            if posts.count > maxPosts {
                Text("A thread can have \(maxPosts) posts.").font(.footnote).foregroundStyle(.red)
            }
        }
        .animation(.snappy, value: posts.count)
    }

    private func post(_ index: Int) -> some View {
        let last = index == posts.count - 1
        let tight = counter.tightest(posts[index], linking: linking && last, in: destinations)
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                if posts.count > 1 { Text("\(index + 1) of \(posts.count)") }
                Spacer()
                if empty {
                    // Nothing written: the counts in the composer are the ones that apply.
                    Text("Your site’s text")
                } else {
                    Text("\(tight.count)/\(tight.limit)")
                        .monospacedDigit()
                        .foregroundStyle(tight.count > tight.limit ? Color.red : Color.secondary)
                        .contentTransition(.numericText())
                        .accessibilityLabel("\(tight.count) of \(tight.limit) characters")
                }
                if posts.count > 1 {
                    Menu {
                        if index > 0 { Button("Join with Previous", systemImage: "arrow.up.to.line") { join(index) } }
                        Button("Insert Post After", systemImage: "plus") { posts.insert("", at: index + 1) }
                            .disabled(posts.count >= maxPosts)
                        Button("Delete", systemImage: "trash", role: .destructive) { posts.remove(at: index) }
                    } label: {
                        Image(systemName: "ellipsis.circle").imageScale(.large)
                    }
                    .accessibilityLabel("Post \(index + 1) Actions")
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            MentionEditor(text: binding(index), service: service, follows: follows, minHeight: posts.count > 1 ? 90 : 140,
                          prompt: index == 0 ? (posts.count > 1 ? "First post" : "Your post’s text, shortened to fit") : "Another post")
            if last && linking {
                Label("Then a link to the post", systemImage: "link").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func binding(_ index: Int) -> Binding<String> {
        Binding(get: { posts.indices.contains(index) ? posts[index] : "" }, set: { if posts.indices.contains(index) { posts[index] = $0 } })
    }

    /// Splits text into posts that fit every network the thread goes to, keeping room for the link back.
    private func split(_ text: String) -> [String] {
        let posts = ThreadSplitter.split(text, reservingLink: linking ? counter.link : nil) { counter.fits($0, in: destinations) }
        return posts.isEmpty ? [""] : posts
    }

    private func join(_ index: Int) {
        guard index > 0, posts.indices.contains(index) else { return }
        posts[index - 1] = [posts[index - 1], posts[index]].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        posts.remove(at: index)
    }
}
