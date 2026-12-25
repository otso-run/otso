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
                    if !list.isEmpty {
                        FlowLayout(spacing: 8) {
                            ForEach(list, id: \.self) { tag in
                                Button { withAnimation(.snappy) { tags = Tags.remove(tag, from: tags) } } label: { chip(tag, symbol: "xmark") }
                                    .accessibilityLabel("Remove \(tag)")
                            }
                        }
                        .buttonStyle(.plain)
                        .padding(.vertical, 4)
                    }
                    TextField("Add Tag", text: $input)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .focused($focused)
                        .onSubmit { add(input); focused = true }
                        .onChange(of: input) { _, value in
                            // Typing a comma finishes a tag; whatever follows it keeps being typed.
                            guard let comma = value.lastIndex(of: ",") else { return }
                            let rest = String(value[value.index(after: comma)...]).trimmingCharacters(in: .whitespaces)
                            add(String(value[..<comma]))
                            input = rest
                        }
                        .accessibilityIdentifier("tags.field")
                }
                let suggestions = Tags.suggestions(for: input, current: tags, known: known, limit: 24)
                if !suggestions.isEmpty {
                    Section("Tags You Use") {
                        FlowLayout(spacing: 8) {
                            ForEach(suggestions, id: \.self) { tag in
                                Button { add(tag) } label: { chip(tag, symbol: "plus") }.accessibilityLabel("Add \(tag)")
                            }
                        }
                        .buttonStyle(.plain)
                        .padding(.vertical, 4)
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

    private func add(_ value: String) {
        withAnimation(.snappy) { tags = Tags.add(value, to: tags) }
        input = ""
    }

    private func chip(_ tag: String, symbol: String) -> some View {
        HStack(spacing: 4) {
            Text(tag)
            Image(systemName: symbol).font(.caption2.bold()).foregroundStyle(.secondary)
        }
        .font(.subheadline)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.fill.tertiary, in: Capsule())
    }
}
