import AVFoundation
import AVKit
import OtsoKit
import UIKit

/// A picture or video in the Markdown editor's text, with its caption. A tap opens what can be done with it.
final class FigureView: UIView {
    var figure: PostFigure { didSet { if figure != oldValue { update() } } }
    /// Where its source is in the text.
    var range = NSRange(location: 0, length: 0)
    var changed: (PostFigure?) -> Void = { _ in }
    var opened: () -> Void = {}
    /// Its size is known now, so its room in the text has to change.
    var measured: () -> Void = {}

    private let picture = UIImageView()
    private let caption = UILabel()
    private let badge = UILabel()
    private let mark = UIImageView()
    private let button = UIButton(type: .custom)
    private var loading: Task<Void, Never>?

    // MARK: Room

    /// Room above and below, inside its line.
    private static let margin: CGFloat = 6
    private static let gap: CGFloat = 8
    /// Pictures' sizes in pixels, by address, so one drawn before has its room at once.
    private static var sizes: [String: CGSize] = [:]
    private static var captionFont: UIFont { .preferredFont(forTextStyle: .footnote) }

    static func layout(_ figure: PostFigure, width: CGFloat) -> (size: CGSize, height: CGFloat, picture: CGSize) {
        var pixels = sizes[figure.src] ?? .zero
        if let width = figure.width, let height = figure.height { pixels = CGSize(width: width, height: height) }
        let known = pixels.width > 0 && pixels.height > 0
        // A phone screenshot takes part of the width, as on a post read on a phone.
        var wide = figure.align == .narrow ? min(width * 0.6, 240) : width
        if known, !figure.isVideo { wide = min(wide, pixels.width) }
        let picture = CGSize(width: wide, height: ceil(wide * (known ? pixels.height / pixels.width : 0.6)))
        var height = picture.height + margin * 2
        let words = figure.captionText
        if !words.isEmpty, width > 0 {
            let box = (words as NSString).boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: captionFont], context: nil)
            height += gap + ceil(box.height)
        }
        return (CGSize(width: width, height: height), height, picture)
    }

    init(_ figure: PostFigure) {
        self.figure = figure
        super.init(frame: .zero)
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        picture.layer.cornerRadius = 8
        picture.backgroundColor = .secondarySystemFill
        caption.numberOfLines = 0
        caption.textColor = .secondaryLabel
        mark.tintColor = .white
        mark.contentMode = .center
        badge.text = "ALT"
        badge.font = .systemFont(ofSize: 11, weight: .bold)
        badge.textAlignment = .center
        badge.layer.cornerRadius = 5
        badge.layer.masksToBounds = true
        button.showsMenuAsPrimaryAction = true
        button.accessibilityIdentifier = "figure"
        for view in [picture, caption, mark, badge, button] { addSubview(view) }
        update()
        load()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit { loading?.cancel() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = Self.layout(figure, width: bounds.width).picture
        picture.frame = CGRect(x: 0, y: Self.margin, width: size.width, height: size.height)
        button.frame = picture.frame
        mark.frame = picture.frame
        badge.frame = CGRect(x: 8, y: picture.frame.maxY - 26, width: 34, height: 18)
        let top = picture.frame.maxY + Self.gap
        caption.frame = CGRect(x: 0, y: top, width: bounds.width, height: max(0, bounds.height - Self.margin - top))
    }

    private func update() {
        caption.font = Self.captionFont
        caption.text = figure.captionText
        let described = !figure.alt.trimmingCharacters(in: .whitespaces).isEmpty
        badge.backgroundColor = described ? .white : .black.withAlphaComponent(0.5)
        badge.textColor = described ? .black : .white.withAlphaComponent(0.8)
        button.accessibilityLabel = (figure.isVideo ? "Video" : "Picture") + (described ? ": \(figure.alt)" : ", no description")
        button.menu = menu
        setNeedsLayout()
    }

    // MARK: Picture

    private func load() {
        guard let url = URL(string: figure.src), ["https", "http"].contains(url.scheme) else { return show(nil) }
        let video = figure.isVideo, src = figure.src
        loading = Task { [weak self] in
            let image = await FigureImages.shared.image(url, video: video)
            guard !Task.isCancelled else { return }
            if let image, image.pixels.width > 0, Self.sizes[src] != image.pixels {
                Self.sizes[src] = image.pixels
                self?.measured()
            }
            self?.show(image?.image)
        }
    }

    private func show(_ image: UIImage?) {
        picture.image = image
        let play = UIImage(systemName: "play.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 48))
        let missing = UIImage(systemName: "photo.badge.exclamationmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 28))
        mark.image = figure.isVideo ? play : (image == nil ? missing : nil)
        mark.tintColor = image == nil ? .secondaryLabel : .white
        setNeedsLayout()
    }

    // MARK: Changes

    private var menu: UIMenu {
        var actions: [UIMenuElement] = []
        if figure.isVideo { actions.append(UIAction(title: "Play", image: UIImage(systemName: "play")) { [weak self] _ in self?.play() }) }
        actions.append(UIAction(title: "Edit Description", image: UIImage(systemName: "text.below.photo")) { [weak self] _ in
            guard let self else { return }
            ask("Description", figure.alt) { self.figure.alt = $0 }
        })
        actions.append(UIAction(title: figure.caption.isEmpty ? "Add Caption" : "Edit Caption", image: UIImage(systemName: "captions.bubble")) { [weak self] _ in
            guard let self else { return }
            ask("Caption", figure.caption) { self.figure.caption = $0 }
        })
        let places: [(PostFigure.Align, String)] = [(.full, "Full Width"), (.right, "Beside the Text"), (.narrow, "Beside, Narrow")]
        actions.append(UIMenu(title: "Placement", image: UIImage(systemName: "rectangle.righthalf.inset.filled"), children: places.map { align, title in
            UIAction(title: title, state: figure.align == align ? .on : .off) { [weak self] _ in
                guard let self else { return }
                figure.align = align
                changed(figure)
            }
        }))
        actions.append(UIAction(title: "Edit as Text", image: UIImage(systemName: "chevron.left.forwardslash.chevron.right")) { [weak self] _ in self?.opened() })
        actions.append(UIAction(title: "Remove", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in self?.changed(nil) })
        return UIMenu(children: actions)
    }

    private func ask(_ title: String, _ text: String, save: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = text
            field.autocapitalizationType = .sentences
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Save", style: .default) { [weak self, weak alert] _ in
            guard let self else { return }
            save((alert?.textFields?.first?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            changed(figure)
        })
        presenter?.present(alert, animated: true)
    }

    private func play() {
        guard let url = URL(string: figure.src) else { return }
        let player = AVPlayerViewController()
        player.player = AVPlayer(url: url)
        presenter?.present(player, animated: true) { player.player?.play() }
    }

    private var presenter: UIViewController? {
        var top = window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }
}

/// Fetches the pictures in a post, and a frame of each video, at a size for the editor.
actor FigureImages {
    static let shared = FigureImages()
    struct Loaded: Sendable { let image: UIImage; let pixels: CGSize }

    private let kept = NSCache<NSURL, Box>()
    private final class Box { let loaded: Loaded; init(_ loaded: Loaded) { self.loaded = loaded } }

    init() { kept.countLimit = 40 }

    func image(_ url: URL, video: Bool) async -> Loaded? {
        if let box = kept.object(forKey: url as NSURL) { return box.loaded }
        guard let loaded = video ? await Self.frame(url) : await Self.picture(url) else { return nil }
        kept.setObject(Box(loaded), forKey: url as NSURL)
        return loaded
    }

    private static func picture(_ url: URL) async -> Loaded? {
        guard let (data, _) = try? await URLSession.shared.data(from: url), let image = UIImage(data: data) else { return nil }
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        guard pixels.width > 0, pixels.height > 0 else { return nil }
        let scale = min(1, 1400 / max(pixels.width, pixels.height))
        let small = await image.byPreparingThumbnail(ofSize: CGSize(width: pixels.width * scale, height: pixels.height * scale))
        return Loaded(image: small ?? image, pixels: pixels)
    }

    private static func frame(_ url: URL) async -> Loaded? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1400, height: 1400)
        guard let frame = try? await generator.image(at: .zero).image else { return nil }
        return Loaded(image: UIImage(cgImage: frame), pixels: CGSize(width: frame.width, height: frame.height))
    }
}
