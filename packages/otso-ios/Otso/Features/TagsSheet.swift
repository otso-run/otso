import SwiftUI
import OtsoKit

/// A draft's tags, from its menu in the list: tap one to take it off, and tap a suggestion or type to add one.
struct TagsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let draft: Draft
    @State private var tags = ""
    @State private var input = ""
    /// Tags used on the site's posts and in drafts, most used first.
    @State private var known: [String] = []
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section(draft.displayTitle) {
                    let list = Tags.list(tags)
                    if !list.isEmpty { TagPills(tags: list, symbol: "xmark", verb: "Remove") { tags = Tags.remove($0, from: tags) } }
                    TagField(tags: $tags, input: $input)
                        .focused($focused)
                        .onSubmit { focused = true }
                        .accessibilityIdentifier("tags.field")
                }
                let suggestions = Tags.suggestions(for: input, current: tags, known: known, limit: 24)
                if !suggestions.isEmpty {
                    Section("Tags You Use") {
                        TagPills(tags: suggestions, symbol: "plus", verb: "Add") { tags = Tags.add($0, to: tags); input = "" }
                    }
                }
            }
            .navigationTitle("Tags")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    // A tag still in the field counts too.
                    Button("Done") { store.setTags(draft.id, Tags.add(input, to: tags)); dismiss() }
                        .accessibilityIdentifier("tags.done")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            tags = draft.tags
            known = store.knownTags()
            focused = true
        }
        .task {
            await store.refreshTags()
            withAnimation(.snappy) { known = store.knownTags() }
        }
    }
}
