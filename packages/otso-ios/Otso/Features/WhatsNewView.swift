import SwiftUI
import OtsoKit

/// This build: its version, when it was built, and its release notes.
enum AppBuild {
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    static let number = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    /// Written into the app by the Record Build Date build phase.
    static let date: Date? = text("BuildDate", "txt").flatMap { TimeInterval($0.trimmingCharacters(in: .whitespacesAndNewlines)) }.map(Date.init(timeIntervalSince1970:))
    static let notes = ReleaseNotes.parse(text("ReleaseNotes", "md") ?? "")
    private static let seenKey = "releaseNotesSeen"

    static var currentNotes: [ReleaseNotes] { notes.filter { $0.version == version && !$0.items.isEmpty } }

    /// The notes to show the first time this version is opened, with those of any versions skipped since the last one.
    static var unseenNotes: [ReleaseNotes] {
        #if DEBUG
        // UI tests ask for the notes; otherwise they would cover what is being tested.
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--release-notes") { return currentNotes }
        if arguments.contains("--no-release-notes") || arguments.contains("--fixture") && !arguments.contains("--release-notes-seen") { return [] }
        #endif
        return ReleaseNotes.unseen(notes, current: version, seen: SharedStorage.defaults.string(forKey: seenKey))
    }

    static func notesSeen() { SharedStorage.defaults.set(version, forKey: seenKey) }

    private static func text(_ name: String, _ type: String) -> String? {
        Bundle.main.url(forResource: name, withExtension: type).flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }
}

/// Release notes waiting to be shown in a sheet.
struct WhatsNew: Identifiable {
    let notes: [ReleaseNotes]
    var id: String { notes.map(\.version).joined(separator: " ") }
    init?(_ notes: [ReleaseNotes]) {
        if notes.isEmpty { return nil }
        self.notes = notes
    }
}

struct WhatsNewView: View {
    @Environment(\.dismiss) private var dismiss
    let notes: [ReleaseNotes]

    var body: some View {
        NavigationStack {
            List(notes, id: \.version) { version in
                Section("Version \(version.version)") {
                    ForEach(version.items, id: \.self) { Text($0) }
                }
            }
            .navigationTitle("What’s New")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("whatsnew.done")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The end of Settings: the release notes again, this build's version and when it was built.
struct AboutThisBuild: View {
    @State private var news: WhatsNew?

    var body: some View {
        Section {
            if let current = WhatsNew(AppBuild.currentNotes) {
                Button("What’s New") { news = current }
                    .accessibilityIdentifier("settings.whatsnew")
                    .sheet(item: $news) { WhatsNewView(notes: $0.notes) }
            }
        } footer: {
            Text(label)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
                .textSelection(.enabled)
                .accessibilityIdentifier("settings.version")
        }
    }

    private var label: String {
        let version = "Version \(AppBuild.version) (\(AppBuild.number))"
        guard let date = AppBuild.date else { return version }
        return version + "\nBuilt " + date.formatted(date: .abbreviated, time: .shortened)
    }
}
