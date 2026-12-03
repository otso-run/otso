import SwiftUI
import OtsoKit

/// A text editor that suggests followed accounts while an @mention is typed.
struct MentionEditor: View {
    @Binding var text: String
    let service: SocialService
    let follows: [FollowedAccount]
    var minHeight: CGFloat = 140
    /// Shown while the text is empty.
    var prompt: String?
    /// Where the cursor is, as an offset, so it survives edits to the text. The end before iOS 18.
    @State private var cursor: Int?
    @State private var request: Int?
    /// The editor types into its own copy, written back on each change. Bound straight to a binding
    /// built from the parent's state, fast typing lost keystrokes as each change re-rendered the parent.
    @State private var local: String

    init(text: Binding<String>, service: SocialService, follows: [FollowedAccount], minHeight: CGFloat = 140, prompt: String? = nil) {
        _text = text; self.service = service; self.follows = follows; self.minHeight = minHeight; self.prompt = prompt
        _local = State(initialValue: text.wrappedValue)
    }

    private var mention: (range: Range<String.Index>, query: String)? {
        let current = shown
        let offset = min(cursor ?? current.count, current.count)
        return SocialText.mentionQuery(current, cursor: current.index(current.startIndex, offsetBy: offset))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // A hidden copy of the text sets the height, so the editor grows with what is written
            // instead of clipping it inside a scroll view. The extra line keeps room below the last one.
            Text(shown + "\n ")
                .padding(.horizontal, 5)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
                .hidden()
                .accessibilityHidden(true)
                .overlay { editor.scrollContentBackground(.hidden).scrollDisabled(true) }
                .overlay(alignment: .topLeading) {
                    if let prompt, shown.isEmpty {
                        Text(prompt).foregroundStyle(.tertiary).padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false)
                    }
                }
                .padding(8)
                .background(.fill.quaternary, in: .rect(cornerRadius: 12))
            if let mention {
                let matches = SocialText.suggestions(mention.query, in: follows, service: service)
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(matches, id: \.handle) { account in
                            Button { insert(account, at: mention.range) } label: {
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(account.name).font(.subheadline.weight(.medium)).foregroundStyle(Color.primary)
                                    Text("@" + account.handle).font(.caption).foregroundStyle(Color.secondary)
                                }
                                .lineLimit(1)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(.fill.tertiary, in: .rect(cornerRadius: 10))
                            }
                            .buttonStyle(.plain)
                        }
                        if matches.isEmpty && !mention.query.isEmpty {
                            Text(follows.contains { $0.service == service } ? "No matches. Type the full handle." : "Type the full handle.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .scrollClipDisabled()
                .transition(.opacity)
            }
        }
        .animation(.snappy, value: mention?.query)
        // Text changed from outside, such as a split or a join, replaces the editor's copy.
        .onChange(of: local) { if text != local { text = local } }
        .onChange(of: text) { if text != local { local = text } }
    }

    private var shown: String { local }

    @ViewBuilder private var editor: some View {
        if #available(iOS 18.0, *) {
            SelectingEditor(text: $local, cursor: $cursor, request: $request)
        } else {
            TextEditor(text: $local)
        }
    }

    private func insert(_ account: FollowedAccount, at range: Range<String.Index>) {
        let result = SocialText.insert(account, into: shown, replacing: range)
        local = result.text
        cursor = result.cursor
        request = result.cursor
    }
}

@available(iOS 18.0, *)
struct SelectingEditor: View {
    @Binding var text: String
    @Binding var cursor: Int?
    /// A cursor position to move to, after a mention is inserted.
    @Binding var request: Int?
    @State private var selection: TextSelection?

    var body: some View {
        TextEditor(text: $text, selection: $selection)
            .onChange(of: selection) {
                guard case .selection(let range)? = selection?.indices, range.upperBound <= text.endIndex else { cursor = nil; return }
                cursor = text.distance(from: text.startIndex, to: range.upperBound)
            }
            .onChange(of: request) {
                guard let request else { return }
                selection = TextSelection(insertionPoint: text.index(text.startIndex, offsetBy: min(request, text.count)))
                self.request = nil
            }
    }
}
