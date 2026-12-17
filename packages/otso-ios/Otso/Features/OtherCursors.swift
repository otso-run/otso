import UIKit

/// Another device's caret in the draft open here, placed in the text this device shows.
struct OtherCursor: Equatable, Identifiable {
    /// The hub's name for the other device's connection.
    let id: String
    /// Shown beside the caret, such as "iPhone" or "Light Phone".
    let name: String
    /// UTF-16 offset into the text, as `UITextView` counts.
    let offset: Int

    /// The same colour for one device on every redraw, from a palette that reads in light and dark mode.
    var color: UIColor {
        let palette: [UIColor] = [.systemOrange, .systemPurple, .systemGreen, .systemPink, .systemTeal, .systemIndigo, .systemRed, .systemBrown]
        let hash = id.utf8.reduce(UInt32(5381)) { ($0 &<< 5) &+ $0 &+ UInt32($1) }
        return palette[Int(hash % UInt32(palette.count))]
    }
}

/// This device's name beside its caret on the others.
enum DeviceName {
    static var current: String {
        #if targetEnvironment(macCatalyst)
        return "Mac"
        #else
        if ProcessInfo.processInfo.isiOSAppOnMac { return "Mac" }
        return UIDevice.current.model
        #endif
    }
}

/// A text view that shows other devices' carets, each a coloured bar with the device's name above it. They are
/// subviews of the text view, so they scroll with the text, and they are placed again whenever it lays out.
final class CursorTextView: UITextView {
    var others: [OtherCursor] = [] {
        didSet { if others != oldValue { placeOthers() } }
    }

    private var marks: [String: Mark] = [:]

    /// Should have the keyboard; taken up as soon as it's in a window, for a body asked to focus before it was shown.
    var wantsFocus = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, wantsFocus, !isFirstResponder { becomeFirstResponder() }
    }

    /// The widest the text runs, margins included, as the composer's other fields: on a wide screen the side
    /// insets grow to centre it, so the whole view still scrolls and its scroll bar stays at the edge.
    static let column: CGFloat = 700
    /// The side margin, as the composer's other fields have it; the text's line padding adds 5 to `inset`.
    static let margin: CGFloat = 20
    /// Keeps the text in the column. Set by editors that fill the screen; others keep their own insets.
    var fitsColumn = false

    override func layoutSubviews() {
        if fitsColumn {
            let side = max(0, (bounds.width - Self.column) / 2) + Self.margin - textContainer.lineFragmentPadding
            if textContainerInset.left != side || textContainerInset.right != side {
                textContainerInset.left = side
                textContainerInset.right = side
            }
        }
        super.layoutSubviews()
        placeOthers()
    }

    /// Places every caret in the text as it reads now. Call after the text changes.
    func placeOthers() {
        let length = (text as NSString?)?.length ?? 0
        var kept = Set<String>()
        for other in others {
            guard let position = position(from: beginningOfDocument, offset: min(max(other.offset, 0), length)) else { continue }
            let caret = caretRect(for: position)
            guard !caret.isNull, !caret.isInfinite else { continue }
            let mark = marks[other.id] ?? {
                let made = Mark()
                addSubview(made)
                marks[other.id] = made
                return made
            }()
            mark.show(other, at: caret)
            bringSubviewToFront(mark)
            kept.insert(other.id)
        }
        for (id, mark) in marks where !kept.contains(id) {
            mark.removeFromSuperview()
            marks[id] = nil
        }
    }

    /// One device's caret and name.
    private final class Mark: UIView {
        private let bar = UIView()
        private let label = PaddedLabel()

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            bar.layer.cornerRadius = 1
            label.font = .systemFont(ofSize: 11, weight: .semibold)
            label.textColor = .white
            label.layer.cornerRadius = 4
            label.layer.masksToBounds = true
            addSubview(bar)
            addSubview(label)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        func show(_ other: OtherCursor, at caret: CGRect) {
            let color = other.color
            bar.backgroundColor = color
            label.backgroundColor = color
            label.text = other.name
            let size = label.intrinsicContentSize
            // The name sits above the caret, or below it on the first line, where there's no room above.
            let above = caret.minY - size.height >= 0
            let labelFrame = CGRect(x: caret.minX - 1, y: above ? caret.minY - size.height : caret.maxY, width: size.width, height: size.height)
            let barFrame = CGRect(x: caret.minX - 1, y: caret.minY, width: 2, height: caret.height)
            let bounds = barFrame.union(labelFrame)
            frame = bounds
            bar.frame = barFrame.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
            label.frame = labelFrame.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
        }
    }

    private final class PaddedLabel: UILabel {
        override var intrinsicContentSize: CGSize {
            let size = super.intrinsicContentSize
            return CGSize(width: size.width + 8, height: size.height + 2)
        }
        override func drawText(in rect: CGRect) { super.drawText(in: rect.insetBy(dx: 4, dy: 1)) }
    }
}
