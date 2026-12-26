import SwiftUI
import UIKit
import OtsoKit

/// What the body editor offers at its caret. The composer shows it above the action bar.
@MainActor @Observable
final class Offers {
    private(set) var items: [Suggestion] = []
    @ObservationIgnored private weak var view: UITextView?
    /// The text the suggestions were made for: their edits fit no other.
    @ObservationIgnored private var text = ""

    /// Looks again at what is being typed. Editors call it when their text or caret changes.
    func update(_ view: UITextView, help: WritingHelp?) {
        guard let help, view.isFirstResponder, view.selectedRange.length == 0, view.markedTextRange == nil else { clear(); return }
        self.view = view
        text = view.text ?? ""
        let found = help.suggestions(in: text, caret: view.selectedRange.location)
        if found != items { items = found }
    }

    func clear() { if !items.isEmpty { items = [] } }

    func pick(_ item: Suggestion) {
        clear()
        if let view, view.text == text { view.make(item.edit) }
    }
}

/// The posts or people to pick from, best match first.
struct OffersList: View {
    let offers: Offers
    /// Three and a half rows show, so it's clear when there are more.
    @ScaledMetric private var row = 52.0

    var body: some View {
        if !offers.items.isEmpty {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(offers.items.enumerated()), id: \.offset) { _, item in
                        Button { offers.pick(item) } label: {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.title).font(.body).foregroundStyle(Color.primary)
                                Text(item.detail).font(.caption).foregroundStyle(Color.secondary)
                            }
                            .lineLimit(1)
                            .padding(.horizontal, 16)
                            .frame(maxWidth: .infinity, minHeight: row, maxHeight: row, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("suggestion")
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: row * min(Double(offers.items.count), 3.5))
            .background(.bar, in: .rect(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(.separator.opacity(0.5)))
            .clipShape(.rect(cornerRadius: 20))
            // Another list starts at its top.
            .id(offers.items.map(\.detail))
        }
    }
}

extension UITextView {
    /// Makes an edit through the text view, so it can be undone, and puts the caret where it belongs.
    func make(_ edit: TextEdit) {
        guard let start = position(from: beginningOfDocument, offset: edit.range.location),
              let end = position(from: start, offset: edit.range.length),
              let range = textRange(from: start, to: end) else { return }
        replace(range, withText: edit.text)
        selectedRange = NSRange(location: edit.caret, length: 0)
        delegate?.textViewDidChange?(self)
    }

    /// Links a post's exact name when `]]` was just typed after it. Returns whether it did.
    func linkClosedBrackets(_ help: WritingHelp?) -> Bool {
        guard markedTextRange == nil, selectedRange.length == 0,
              let edit = help?.closed(in: text ?? "", caret: selectedRange.location) else { return false }
        make(edit)
        return true
    }
}

/// Tags as pills in a row that wraps. Tapping one does `action`.
struct TagPills: View {
    let tags: [String]
    let symbol: String
    /// What tapping does, for VoiceOver: "Add" or "Remove".
    let verb: String
    let action: (String) -> Void

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(tags, id: \.self) { tag in
                Button { withAnimation(.snappy) { action(tag) } } label: {
                    HStack(spacing: 4) {
                        Text(tag)
                        Image(systemName: symbol).font(.caption2.bold()).foregroundStyle(.secondary)
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(.fill.tertiary, in: Capsule())
                }
                .accessibilityLabel("\(verb) \(tag)")
            }
        }
        .buttonStyle(.plain)
        .padding(.vertical, 4)
    }
}

/// Types tags into a comma-separated list: a comma or Return finishes one.
struct TagField: View {
    @Binding var tags: String
    @Binding var input: String

    var body: some View {
        TextField("Add Tag", text: $input)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.done)
            .onSubmit { add(input); input = "" }
            .onChange(of: input) { _, value in
                // Whatever follows the comma keeps being typed.
                guard let comma = value.lastIndex(of: ",") else { return }
                let rest = String(value[value.index(after: comma)...]).trimmingCharacters(in: .whitespaces)
                add(String(value[..<comma]))
                input = rest
            }
    }

    private func add(_ value: String) { withAnimation(.snappy) { tags = Tags.add(value, to: tags) } }
}
