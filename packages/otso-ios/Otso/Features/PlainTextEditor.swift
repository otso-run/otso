import SwiftUI
import UIKit
import OtsoKit

/// The composer's plain text body, a text view so that it can show where other devices are typing in the same draft
/// and tell them where its own caret is. Grows with its text inside a scroll view, or fills and scrolls on its own.
struct PlainTextEditor: UIViewRepresentable {
    @Binding var text: String
    /// Shown while the text is empty.
    var prompt = ""
    var monospaced = false
    /// Grows with the text (for a body inside a scroll view) instead of scrolling itself.
    var grows = false
    /// The fewest lines it shows while growing.
    var minimumLines = 3
    var plainInput = false
    /// Return continues a Markdown list or quote, and ends it on an empty item.
    var continuesLists = false
    var accessibilityLabel = ""
    /// Whether it has the keyboard; set it to give it or take it away.
    @Binding var focused: Bool
    var others: [OtherCursor] = []
    /// This device's caret moved, as a UTF-16 offset.
    var caretMoved: (Int) -> Void = { _ in }
    /// Posts to link to and people to mention, shown in `offers` while one is typed.
    var help: WritingHelp?
    var offers: Offers?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> CursorTextView {
        let view = CursorTextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.adjustsFontForContentSizeCategory = true
        view.font = font
        view.isScrollEnabled = !grows
        view.keyboardDismissMode = .interactive
        if grows {
            // Lined up with the composer's other fields, as a text field is.
            view.textContainerInset = .zero
            view.textContainer.lineFragmentPadding = 0
            view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        } else {
            // Fills the screen, so it keeps the article's margins and column itself.
            view.alwaysBounceVertical = true
            view.textContainerInset = UIEdgeInsets(top: 8, left: 15, bottom: 32, right: 15)
            view.fitsColumn = true
        }
        if plainInput {
            view.autocorrectionType = .no
            view.autocapitalizationType = .none
            view.smartQuotesType = .no
            view.smartDashesType = .no
        }
        view.accessibilityIdentifier = "composer.content"
        view.accessibilityLabel = accessibilityLabel
        view.text = text

        let placeholder = UILabel()
        placeholder.font = font
        placeholder.adjustsFontForContentSizeCategory = true
        placeholder.textColor = .placeholderText
        placeholder.numberOfLines = 0
        placeholder.isAccessibilityElement = false
        placeholder.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(placeholder)
        let inset = view.textContainerInset, padding = view.textContainer.lineFragmentPadding
        NSLayoutConstraint.activate([
            placeholder.topAnchor.constraint(equalTo: view.topAnchor, constant: inset.top),
            placeholder.leadingAnchor.constraint(equalTo: view.frameLayoutGuide.leadingAnchor, constant: inset.left + padding),
            placeholder.trailingAnchor.constraint(lessThanOrEqualTo: view.frameLayoutGuide.trailingAnchor, constant: -(inset.right + padding)),
        ])
        context.coordinator.view = view
        context.coordinator.placeholder = placeholder
        context.coordinator.update()
        return view
    }

    func updateUIView(_ view: CursorTextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.placeholder?.text = prompt
        view.accessibilityLabel = accessibilityLabel
        if view.text != text {
            // Text from elsewhere, such as another device typing into the same draft, keeps the caret where it was.
            let old = view.text ?? "", selected = view.selectedRange
            view.text = text
            if view.isFirstResponder {
                let start = TextDiff.moveCaret(old, text, selected.location)
                let end = TextDiff.moveCaret(old, text, selected.location + selected.length)
                view.selectedRange = NSRange(location: start, length: max(0, end - start))
            }
            if grows { view.invalidateIntrinsicContentSize() }
        }
        view.others = others
        view.placeOthers()
        coordinator.update()
        view.wantsFocus = focused
        if focused != view.isFirstResponder {
            // Outside the update, as UIKit asks of first responder changes.
            DispatchQueue.main.async {
                guard view.window != nil, self.focused != view.isFirstResponder else { return }
                if self.focused { view.becomeFirstResponder() } else { view.resignFirstResponder() }
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: CursorTextView, context: Context) -> CGSize? {
        guard grows, let width = proposal.width, width > 0, width.isFinite else { return nil }
        let fitted = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let lineHeight = (view.font ?? font).lineHeight
        return CGSize(width: width, height: max(ceil(fitted.height), ceil(lineHeight * CGFloat(minimumLines))))
    }

    private var font: UIFont {
        let body = UIFont.preferredFont(forTextStyle: .body)
        guard monospaced else { return body }
        return UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 17, weight: .regular))
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: PlainTextEditor
        weak var view: CursorTextView?
        weak var placeholder: UILabel?
        /// A bracket is being typed, which may finish a `[[link]]`.
        private var closing = false

        init(_ parent: PlainTextEditor) { self.parent = parent }

        func update() { placeholder?.isHidden = !(view?.text ?? "").isEmpty }

        func textViewDidChange(_ textView: UITextView) {
            if parent.text != textView.text { parent.text = textView.text }
            update()
            if parent.grows { textView.invalidateIntrinsicContentSize() }
            (textView as? CursorTextView)?.placeOthers()
            if closing { closing = false; if textView.linkClosedBrackets(parent.help) { return } }
            parent.offers?.update(textView, help: parent.help)
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            closing = text.hasSuffix("]")
            return !(parent.continuesLists && textView.continueList(range, text))
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard textView.isFirstResponder, textView.markedTextRange == nil else { return }
            parent.caretMoved(NSMaxRange(textView.selectedRange))
            parent.offers?.update(textView, help: parent.help)
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            if !parent.focused { parent.focused = true }
            parent.caretMoved(NSMaxRange(textView.selectedRange))
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            if parent.focused { parent.focused = false }
            parent.offers?.clear()
        }
    }
}

extension UITextView {
    /// Return in a Markdown list or quote starts the next item, or ends the list on an empty one.
    /// Returns whether it took the key, so the delegate can let ordinary new lines through.
    func continueList(_ range: NSRange, _ replacement: String) -> Bool {
        guard replacement == "\n", markedTextRange == nil,
              let edit = ListContinuation.returnKey(in: text ?? "", selection: range) else { return false }
        make(edit)
        return true
    }
}
