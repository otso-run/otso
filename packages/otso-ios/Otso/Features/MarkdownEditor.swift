import SwiftUI
import UIKit
import OtsoKit

/// Edits Markdown source as the post will read: the text stays Markdown, and is styled as you type, with its
/// pictures and videos drawn in it. Syntax and HTML tags are hidden, except faded around the caret, to be edited.
struct MarkdownEditor: UIViewRepresentable {
    @Binding var text: String
    let controller: RichTextController
    /// Where other devices with this draft open are typing.
    var others: [OtherCursor] = []
    /// This device's caret moved, as a UTF-16 offset.
    var caretMoved: (Int) -> Void = { _ in }
    /// Posts to link to and people to mention, shown in `offers` while one is typed.
    var help: WritingHelp?
    var offers: Offers?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MarkdownTextView {
        let view = MarkdownTextView.make()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.smartDashesType = .no
        view.textContainerInset = UIEdgeInsets(top: 8, left: 15, bottom: 32, right: 15)
        view.fitsColumn = true
        view.accessibilityLabel = "Article"
        view.accessibilityIdentifier = "article.content"
        context.coordinator.view = view
        controller.target = context.coordinator
        let coordinator = context.coordinator
        view.figureChanged = { [weak coordinator] range, figure in coordinator?.change(range, to: figure) }
        view.figureOpened = { [weak coordinator] range in coordinator?.openSource(range) }
        view.needsStyling = { [weak coordinator] in coordinator?.restyle() }
        view.text = text
        coordinator.restyle()
        return view
    }

    func updateUIView(_ view: MarkdownTextView, context: Context) {
        context.coordinator.parent = self
        controller.target = context.coordinator
        view.others = others
        guard view.text != text else { return }
        // Text from elsewhere, such as another device typing into the same draft, keeps the caret where it was.
        let old = view.text ?? "", selected = view.selectedRange
        view.text = text
        context.coordinator.restyle()
        if view.isFirstResponder {
            let start = TextDiff.moveCaret(old, text, selected.location)
            let end = TextDiff.moveCaret(old, text, selected.location + selected.length)
            view.selectedRange = NSRange(location: start, length: max(0, end - start))
        }
        view.placeOthers()
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, FormattingTarget {
        var parent: MarkdownEditor
        weak var view: MarkdownTextView?
        /// Kept while the link alert has focus, so the link goes where the selection was.
        private var selection = NSRange(location: 0, length: 0)
        /// A bracket is being typed, which may finish a `[[link]]`.
        private var closing = false

        init(_ parent: MarkdownEditor) { self.parent = parent }

        func textViewDidChange(_ textView: UITextView) {
            if parent.text != textView.text { parent.text = textView.text }
            restyle()
            (textView as? CursorTextView)?.placeOthers()
            if closing { closing = false; if textView.linkClosedBrackets(parent.help) { return } }
            parent.offers?.update(textView, help: parent.help)
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            closing = text.hasSuffix("]")
            return !textView.continueList(range, text)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard textView.isFirstResponder else { return }
            selection = textView.selectedRange
            reveal()
            if textView.markedTextRange == nil { parent.caretMoved(NSMaxRange(textView.selectedRange)) }
            parent.offers?.update(textView, help: parent.help)
        }

        func textViewDidBeginEditing(_ textView: UITextView) { reveal() }

        func textViewDidEndEditing(_ textView: UITextView) { restyle(); parent.offers?.clear() }

        // MARK: Styling

        private static var body: UIFont { .preferredFont(forTextStyle: .body) }

        private static var base: [NSAttributedString.Key: Any] {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 3
            return [.font: body, .foregroundColor: UIColor.label, .paragraphStyle: paragraph]
        }

        /// The text last styled, and what was found in it.
        private var source: String?
        private var spans: [MarkdownSpan] = []
        /// The formatted words whose syntax shows, because the caret is in them.
        private var revealed: Set<NSRange> = []

        /// Styles the text from its Markdown. Only paragraphs that look different are touched, so the rest keep their layout.
        func restyle() {
            guard let view, view.markedTextRange == nil else { return }
            let text = view.text ?? ""
            if text != source {
                source = text
                spans = MarkdownStyle.spans(in: text).sorted { order($0.kind) < order($1.kind) }
                revealed = []
            }
            revealed = around(view)
            let styled = NSMutableAttributedString(string: text, attributes: Self.base)
            var figures: [(NSRange, PostFigure)] = []
            for span in spans where NSMaxRange(span.range) <= styled.length {
                if case .figure(let figure) = span.kind, !isRevealed(span) { figures.append((span.range, figure)) }
                apply(span, to: styled, in: view)
            }
            let storage = view.textStorage, whole = styled.string as NSString
            guard storage.length == styled.length else { return }
            storage.beginEditing()
            var at = 0
            while at < whole.length {
                let paragraph = whole.paragraphRange(for: NSRange(location: at, length: 0))
                at = NSMaxRange(paragraph)
                let new = styled.attributedSubstring(from: paragraph)
                guard !storage.attributedSubstring(from: paragraph).isEqual(to: new) else { continue }
                new.enumerateAttributes(in: NSRange(location: 0, length: new.length)) { attributes, part, _ in
                    storage.setAttributes(attributes, range: NSRange(location: paragraph.location + part.location, length: part.length))
                }
            }
            storage.endEditing()
            view.typingAttributes = Self.base
            view.show(figures)
        }

        /// Shows the syntax around the caret, and hides it again where the caret was.
        private func reveal() {
            // While typing, the text changes first and is styled after.
            guard let view, view.markedTextRange == nil, view.text == source, around(view) != revealed else { return }
            restyle()
            view.placeOthers()
        }

        private func around(_ view: UITextView) -> Set<NSRange> {
            guard view.isFirstResponder else { return [] }
            let caret = view.selectedRange
            // Nothing moves under a finger that is selecting.
            guard caret.length == 0 else { return revealed }
            return Set(spans.compactMap(\.within).filter { caret.location >= $0.location && caret.location <= NSMaxRange($0) })
        }

        private func isRevealed(_ span: MarkdownSpan) -> Bool { span.within.map(revealed.contains) ?? true }

        /// Blocks first, then inline styles, then faded syntax, then what is drawn instead of it.
        private func order(_ kind: MarkdownSpan.Kind) -> Int {
            switch kind {
            case .heading, .quote, .codeBlock, .aside, .itemStart: return 0
            case .marker: return 2
            case .bullet, .rule, .figure: return 3
            default: return 1
            }
        }

        private func apply(_ span: MarkdownSpan, to storage: NSMutableAttributedString, in view: MarkdownTextView) {
            let range = span.range
            switch span.kind {
            case .heading(let level):
                let style: UIFont.TextStyle = level == 1 ? .title1 : (level == 2 ? .title2 : .title3)
                storage.addAttribute(.font, value: Self.font(style, traits: .traitBold), range: range)
            case .quote:
                storage.addAttributes([.foregroundColor: UIColor.secondaryLabel, .otsoQuote: true], range: range)
                add(.traitItalic, in: range, of: storage)
                indent(range, of: storage, first: 16, rest: 16)
            case .codeBlock:
                storage.addAttributes([.font: Self.monospaced(Self.body.pointSize * 0.9), .otsoCode: true], range: range)
                indent(range, of: storage, first: 10, rest: 10)
            case .strong: add(.traitBold, in: range, of: storage)
            case .emphasis: add(.traitItalic, in: range, of: storage)
            case .strikethrough:
                storage.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range)
            case .code:
                storage.enumerateAttribute(.font, in: range) { value, part, _ in
                    let size = (value as? UIFont)?.pointSize ?? Self.body.pointSize
                    storage.addAttribute(.font, value: Self.monospaced(size * 0.92), range: part)
                }
                storage.addAttribute(.backgroundColor, value: UIColor.secondarySystemFill, range: range)
            case .link:
                storage.addAttribute(.foregroundColor, value: UIColor.tintColor, range: range)
            case .aside:
                storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
            case .marker:
                storage.addAttribute(.foregroundColor, value: UIColor.tertiaryLabel, range: range)
                guard !isRevealed(span) else { return }
                storage.addAttribute(.otsoHidden, value: true, range: range)
                storage.removeAttribute(.backgroundColor, range: range)
                // Hidden characters that start a line would be laid out at the end of the one before, so the first keeps its place.
                if range.location == 0 || (storage.string as NSString).character(at: range.location - 1) == 10 {
                    storage.addAttribute(.otsoSpace, value: true, range: NSRange(location: range.location, length: 1))
                }
                // A code block's fences, out of sight, are the room above and below the code in its box.
                if storage.attribute(.otsoCode, at: range.location, effectiveRange: nil) != nil {
                    let line = (storage.string as NSString).paragraphRange(for: range)
                    storage.addAttribute(.paragraphStyle, value: Self.line(10), range: line)
                }
            case .itemStart:
                // An item's later lines start under its words, not under its bullet.
                let start = (storage.string as NSString).substring(with: range).replacingOccurrences(of: "[-*+]", with: "\u{2022}", options: .regularExpression)
                let width = (start as NSString).size(withAttributes: [.font: Self.body]).width
                indent(range, of: storage, first: 0, rest: ceil(width))
            case .bullet:
                storage.addAttributes([.otsoBullet: true, .foregroundColor: UIColor.secondaryLabel], range: range)
            case .rule:
                guard !isRevealed(span) else { return }
                storage.addAttribute(.otsoHidden, value: true, range: range)
                storage.addAttributes([.otsoSpace: true, .otsoRule: true], range: NSRange(location: range.location, length: 1))
            case .figure(let figure):
                guard !isRevealed(span) else {
                    return storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
                }
                stand(in: range, of: storage, height: view.height(of: figure))
            }
        }

        /// Hides a picture's source and makes its first line as tall as the picture, which is drawn over it.
        private func stand(in range: NSRange, of storage: NSMutableAttributedString, height: CGFloat) {
            let text = storage.string as NSString
            storage.addAttribute(.otsoHidden, value: true, range: range)
            storage.addAttribute(.otsoSpace, value: true, range: NSRange(location: range.location, length: 1))
            let lines = text.paragraphRange(for: range), first = text.paragraphRange(for: NSRange(location: range.location, length: 0))
            storage.addAttribute(.paragraphStyle, value: Self.line(height), range: first)
            let rest = NSRange(location: NSMaxRange(first), length: NSMaxRange(lines) - NSMaxRange(first))
            // Its other lines hold nothing to see, so they take next to no room.
            if rest.length > 0 { storage.addAttributes([.paragraphStyle: Self.line(0.1), .font: UIFont.systemFont(ofSize: 0.1)], range: rest) }
        }

        private static func line(_ height: CGFloat) -> NSParagraphStyle {
            let style = NSMutableParagraphStyle()
            style.minimumLineHeight = height
            style.maximumLineHeight = height
            return style
        }

        private func indent(_ range: NSRange, of storage: NSMutableAttributedString, first: CGFloat, rest: CGFloat) {
            let lines = (storage.string as NSString).paragraphRange(for: range)
            var changes: [(NSRange, NSParagraphStyle)] = []
            storage.enumerateAttribute(.paragraphStyle, in: lines) { value, part, _ in
                let style = (value as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
                style.firstLineHeadIndent = max(style.firstLineHeadIndent, first)
                style.headIndent = max(style.headIndent, first) + rest - first
                changes.append((part, style))
            }
            for (part, style) in changes { storage.addAttribute(.paragraphStyle, value: style, range: part) }
        }

        private func add(_ trait: UIFontDescriptor.SymbolicTraits, in range: NSRange, of storage: NSMutableAttributedString) {
            storage.enumerateAttribute(.font, in: range) { value, part, _ in
                let font = value as? UIFont ?? Self.body
                if let descriptor = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(trait)) {
                    storage.addAttribute(.font, value: UIFont(descriptor: descriptor, size: font.pointSize), range: part)
                }
            }
        }

        private static func font(_ style: UIFont.TextStyle, traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
            let font = UIFont.preferredFont(forTextStyle: style)
            guard let descriptor = font.fontDescriptor.withSymbolicTraits(traits) else { return font }
            return UIFont(descriptor: descriptor, size: font.pointSize)
        }

        private static func monospaced(_ size: CGFloat) -> UIFont { .monospacedSystemFont(ofSize: size, weight: .regular) }

        // MARK: Commands

        func bold() { wrap("**") }
        func italic() { wrap("*") }

        /// Adds `## ` to the start of the current line, or removes the heading marks already there.
        func heading() {
            guard let view else { return }
            let text = view.text as NSString
            let selected = view.selectedRange
            let line = text.lineRange(for: NSRange(location: selected.location, length: 0))
            let current = text.substring(with: line)
            let hashes = current.prefix { $0 == "#" }.count
            if hashes > 0 {
                let marks = current.dropFirst(hashes).prefix { $0 == " " }.count + hashes
                replace(NSRange(location: line.location, length: marks), with: "", select: NSRange(location: max(line.location, selected.location - marks), length: selected.length))
            } else {
                replace(NSRange(location: line.location, length: 0), with: "## ", select: NSRange(location: selected.location + 3, length: selected.length))
            }
        }

        /// Makes the selection a link to `url`, or adds an empty link with the cursor where its text goes.
        func link(_ url: URL) {
            guard let view else { return }
            let length = (view.text as NSString).length
            let location = min(selection.location, length)
            let range = NSRange(location: location, length: min(selection.length, length - location))
            let label = (view.text as NSString).substring(with: range)
            let markdown = "[\(label)](\(url.absoluteString))"
            let cursor = label.isEmpty ? NSRange(location: location + 1, length: 0) : NSRange(location: location + (markdown as NSString).length, length: 0)
            view.becomeFirstResponder()
            replace(range, with: markdown, select: cursor)
        }

        /// Puts `mark` on both sides of the selection, or takes it away if it is already there.
        private func wrap(_ mark: String) {
            guard let view else { return }
            let text = view.text as NSString
            let range = view.selectedRange
            let count = (mark as NSString).length
            let selected = text.substring(with: range)
            if range.location >= count, NSMaxRange(range) + count <= text.length,
               text.substring(with: NSRange(location: range.location - count, length: count)) == mark,
               text.substring(with: NSRange(location: NSMaxRange(range), length: count)) == mark,
               !(mark == "*" && isBold(text, around: range)) {
                replace(NSRange(location: range.location - count, length: range.length + count * 2), with: selected, select: NSRange(location: range.location - count, length: range.length))
            } else {
                replace(range, with: mark + selected + mark, select: NSRange(location: range.location + count, length: range.length))
            }
        }

        /// Whether the `*` around a range is part of `**`, so italic doesn't unwrap bold.
        private func isBold(_ text: NSString, around range: NSRange) -> Bool {
            range.location >= 2 && NSMaxRange(range) + 2 <= text.length
                && text.substring(with: NSRange(location: range.location - 2, length: 2)) == "**"
                && text.substring(with: NSRange(location: NSMaxRange(range), length: 2)) == "**"
                && !(range.location >= 3 && NSMaxRange(range) + 3 <= text.length
                     && text.substring(with: NSRange(location: range.location - 3, length: 3)) == "***")
        }

        /// Writes a picture back into the text after its description, caption or place changed, or takes it out (nil).
        func change(_ range: NSRange, to figure: PostFigure?) {
            guard let view, NSMaxRange(range) <= (view.text as NSString).length else { return }
            let old = view.text ?? ""
            var range = range
            let source = figure?.source ?? ""
            if figure == nil {
                // Its line goes with it, and the blank line after.
                let text = old as NSString
                while NSMaxRange(range) < text.length, text.character(at: NSMaxRange(range)) == 10, range.length < text.length { range.length += 1 }
            }
            let new = (old as NSString).replacingCharacters(in: range, with: source)
            let caret = TextDiff.moveCaret(old, new, view.selectedRange.location)
            replace(range, with: source, select: NSRange(location: caret, length: 0))
        }

        /// Puts the caret in a picture's source, which shows it as text.
        func openSource(_ range: NSRange) {
            guard let view, NSMaxRange(range) <= (view.text as NSString).length else { return }
            view.becomeFirstResponder()
            view.selectedRange = NSRange(location: NSMaxRange(range), length: 0)
            reveal()
        }

        /// Replaces text through the text view, so the change can be undone.
        private func replace(_ range: NSRange, with string: String, select: NSRange) {
            guard let view,
                  let start = view.position(from: view.beginningOfDocument, offset: range.location),
                  let end = view.position(from: start, offset: range.length),
                  let textRange = view.textRange(from: start, to: end) else { return }
            view.replace(textRange, withText: string)
            view.selectedRange = select
            textViewDidChange(view)
        }
    }
}
