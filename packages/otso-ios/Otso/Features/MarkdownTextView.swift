import SwiftUI
import UIKit
import OtsoKit

extension NSAttributedString.Key {
    /// Characters that are in the text but aren't shown.
    static let otsoHidden = NSAttributedString.Key("run.otso.hidden")
    /// The one character of a hidden stretch that keeps its line, taking no width.
    static let otsoSpace = NSAttributedString.Key("run.otso.space")
    /// A list item's `-`, shown as a bullet.
    static let otsoBullet = NSAttributedString.Key("run.otso.bullet")
    /// A `---`, shown as three dots.
    static let otsoRule = NSAttributedString.Key("run.otso.rule")
    static let otsoQuote = NSAttributedString.Key("run.otso.quote")
    static let otsoCode = NSAttributedString.Key("run.otso.code")
}

/// Lays Markdown out without the characters marked hidden, and draws what is shown for them. The text itself
/// is untouched, so the caret, copying, undo and other devices' edits all count in the post's own Markdown.
/// This is TextKit 1, since TextKit 2 has no way to leave characters out of the layout one by one.
final class MarkdownLayoutManager: NSLayoutManager, NSLayoutManagerDelegate {
    override init() {
        super.init()
        delegate = self
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func layoutManager(_ layoutManager: NSLayoutManager, shouldGenerateGlyphs glyphs: UnsafePointer<CGGlyph>, properties: UnsafePointer<NSLayoutManager.GlyphProperty>, characterIndexes: UnsafePointer<Int>, font: UIFont, forGlyphRange glyphRange: NSRange) -> Int {
        guard let storage = textStorage else { return 0 }
        let text = storage.string as NSString
        var shown = Array(UnsafeBufferPointer(start: glyphs, count: glyphRange.length))
        var kinds = Array(UnsafeBufferPointer(start: properties, count: glyphRange.length))
        var changed = false, run = NSRange(location: 0, length: 0)
        var attributes: [NSAttributedString.Key: Any] = [:]
        for index in 0..<glyphRange.length {
            let character = characterIndexes[index]
            guard character < storage.length else { continue }
            if !NSLocationInRange(character, run) { attributes = storage.attributes(at: character, effectiveRange: &run) }
            if attributes[.otsoSpace] != nil {
                kinds[index] = .controlCharacter; changed = true
            } else if attributes[.otsoHidden] != nil {
                // Line breaks still end their lines, hidden or not.
                if text.character(at: character) != 10 { kinds[index] = .null; changed = true }
            } else if attributes[.otsoBullet] != nil {
                var bullet: [UniChar] = [0x2022], glyph: [CGGlyph] = [0]
                if CTFontGetGlyphsForCharacters(font as CTFont, &bullet, &glyph, 1) { shown[index] = glyph[0]; changed = true }
            }
        }
        guard changed else { return 0 }
        setGlyphs(shown, properties: kinds, characterIndexes: characterIndexes, font: font, forGlyphRange: glyphRange)
        return glyphRange.length
    }

    func layoutManager(_ layoutManager: NSLayoutManager, shouldUse action: NSLayoutManager.ControlCharacterAction, forControlCharacterAt index: Int) -> NSLayoutManager.ControlCharacterAction {
        textStorage?.attribute(.otsoSpace, at: index, effectiveRange: nil) == nil ? action : .whitespace
    }

    func layoutManager(_ layoutManager: NSLayoutManager, boundingBoxForControlGlyphAt glyphIndex: Int, for textContainer: NSTextContainer, proposedLineFragment proposedRect: CGRect, glyphPosition: CGPoint, characterIndex: Int) -> CGRect {
        CGRect(x: glyphPosition.x, y: glyphPosition.y, width: 0, height: 1)
    }

    override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphs, at: origin)
        guard let storage = textStorage, let container = textContainers.first else { return }
        let characters = characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        let left = origin.x + container.lineFragmentPadding, width = container.size.width - container.lineFragmentPadding * 2
        let text = storage.string as NSString
        /// The room of all the lines a stretch of text is on, the parts out of sight and its last line break included.
        func room(_ range: NSRange) -> CGRect {
            var range = range
            if NSMaxRange(range) < storage.length, text.character(at: NSMaxRange(range)) == 10 { range.length += 1 }
            var box = CGRect.null
            enumerateLineFragments(forGlyphRange: glyphRange(forCharacterRange: range, actualCharacterRange: nil)) { rect, _, _, _, _ in box = box.union(rect) }
            return box.offsetBy(dx: origin.x, dy: origin.y)
        }
        func each(_ key: NSAttributedString.Key, _ draw: (CGRect) -> Void) {
            storage.enumerateAttribute(key, in: characters) { value, part, _ in
                guard value != nil else { return }
                var whole = NSRange()
                _ = storage.attribute(key, at: part.location, longestEffectiveRange: &whole, in: NSRange(location: 0, length: storage.length))
                let box = room(whole)
                if !box.isNull { draw(box) }
            }
        }
        each(.otsoCode) { box in
            UIColor.secondarySystemFill.setFill()
            UIBezierPath(roundedRect: CGRect(x: left, y: box.minY, width: width, height: box.height), cornerRadius: 8).fill()
        }
        each(.otsoQuote) { box in
            UIColor.tertiaryLabel.setFill()
            UIBezierPath(roundedRect: CGRect(x: left, y: box.minY, width: 2, height: box.height), cornerRadius: 1).fill()
        }
        each(.otsoRule) { box in
            UIColor.tertiaryLabel.setFill()
            for step in -1...1 {
                UIBezierPath(ovalIn: CGRect(x: left + width / 2 + CGFloat(step) * 18 - 2, y: box.midY - 2, width: 4, height: 4)).fill()
            }
        }
    }
}

/// The Markdown editor's text view, with the post's pictures and videos drawn over the room left for them.
final class MarkdownTextView: CursorTextView {
    /// A picture's description, caption or place changed, or it was removed (nil).
    var figureChanged: (NSRange, PostFigure?) -> Void = { _, _ in }
    /// Asked to edit a picture's source.
    var figureOpened: (NSRange) -> Void = { _ in }
    /// The text has to be styled again, as the room for pictures changed.
    var needsStyling: () -> Void = {}

    private var figures: [FigureView] = []
    private var styledWidth: CGFloat = 0
    /// The text's storage, which the TextKit stack below it doesn't own.
    private var storage: NSTextStorage?

    static func make() -> MarkdownTextView {
        let storage = NSTextStorage(), layout = MarkdownLayoutManager()
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        layout.addTextContainer(container)
        let view = MarkdownTextView(frame: .zero, textContainer: container)
        view.storage = storage
        return view
    }

    /// How wide the text runs.
    private var column: CGFloat { max(0, textContainer.size.width - textContainer.lineFragmentPadding * 2) }

    func height(of figure: PostFigure) -> CGFloat { FigureView.layout(figure, width: column).height }

    /// Draws these pictures, each where its source is in the text.
    func show(_ found: [(NSRange, PostFigure)]) {
        var spare = figures
        figures = found.map { range, figure in
            let view: FigureView
            if let index = spare.firstIndex(where: { $0.figure.src == figure.src }) {
                view = spare.remove(at: index)
            } else {
                view = FigureView(figure)
                view.changed = { [weak self, weak view] figure in if let view { self?.figureChanged(view.range, figure) } }
                view.opened = { [weak self, weak view] in if let view { self?.figureOpened(view.range) } }
                view.measured = { [weak self] in self?.needsStyling() }
                addSubview(view)
            }
            view.figure = figure
            view.range = range
            return view
        }
        spare.forEach { $0.removeFromSuperview() }
        placeFigures()
    }

    private func placeFigures() {
        for view in figures where NSMaxRange(view.range) <= textStorage.length {
            let glyph = layoutManager.glyphIndexForCharacter(at: view.range.location)
            let line = layoutManager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            let size = FigureView.layout(view.figure, width: column).size
            let frame = CGRect(x: textContainerInset.left + textContainer.lineFragmentPadding, y: textContainerInset.top + line.minY, width: size.width, height: size.height)
            if view.frame != frame { view.frame = frame }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if styledWidth != column, column > 0 {
            styledWidth = column
            needsStyling()
        }
        placeFigures()
    }

    /// A drag that starts on a picture scrolls the text.
    override func touchesShouldCancel(in view: UIView) -> Bool { true }
}
