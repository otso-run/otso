import SwiftUI
import OtsoKit

/// One entry from the Otso server, in full.
struct DocumentView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let entry: OtsoEntry
    @State private var document: OtsoDocument?
    @State private var problem: String?
    @State private var savedAt: Date?

    @State private var near: [OtsoEntry] = []

    private var date: Date? { document?.date ?? entry.date }
    private var url: URL? { document?.url ?? entry.url }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(entry.type.isEmpty ? entry.source : "\(entry.source) · \(entry.type)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tint)
                    Text(document?.title ?? entry.title).font(.title2.weight(.semibold)).textSelection(.enabled)
                    if let date {
                        if store.otso.offers("day") {
                            NavigationLink { DayView(date: date) } label: { Text(date, format: .dateTime.weekday(.wide).year().month(.abbreviated).day().hour().minute()) }
                                .accessibilityIdentifier("entry.day")
                        } else {
                            Text(date, format: .dateTime.weekday(.wide).year().month(.abbreviated).day().hour().minute()).foregroundStyle(.secondary)
                        }
                    }
                }
                .font(.subheadline)
                if let savedAt {
                    Label("Offline. Saved \(savedAt.formatted(.relative(presentation: .named))).", systemImage: "wifi.slash").font(.footnote).foregroundStyle(.secondary)
                }
                if let document {
                    if !document.content.isEmpty {
                        Text(document.content).textSelection(.enabled)
                    }
                } else if let problem {
                    Text(problem).foregroundStyle(.secondary)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
                if url != nil || (date != nil && store.otso.offers("day")) {
                    HStack(spacing: 10) {
                        if let url {
                            Button("Open Original", systemImage: "arrow.up.right.square") { openURL(url) }
                                .secondaryAction()
                        }
                        if let date, store.otso.offers("day") {
                            NavigationLink { DayView(date: date) } label: { Label("See That Day", systemImage: "calendar") }
                                .secondaryAction()
                        }
                    }
                    .controlSize(.regular)
                }
                if !near.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Around the Same Time").font(.headline)
                        VStack(spacing: 0) {
                            ForEach(near) { other in
                                NavigationLink { DocumentView(entry: other) } label: {
                                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                                        if let d = other.date { Text(d, format: .dateTime.hour().minute()).font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 64, alignment: .leading) }
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(other.title.isEmpty ? OtsoSnippet.plain(other.snippet) : other.title).lineLimit(1)
                                            Text(other.source).font(.caption).foregroundStyle(.secondary)
                                        }
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                                    }
                                    .padding(.vertical, 10).padding(.horizontal, 14)
                                    .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                if other.id != near.last?.id { Divider().padding(.leading, 14) }
                            }
                        }
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))
                    }
                    .accessibilityIdentifier("entry.near")
                }
                if let document, !document.details.isEmpty {
                    DisclosureGroup("Details") {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(document.details.keys.sorted(), id: \.self) { key in
                                LabeledContent(key, value: document.details[key] ?? "").font(.footnote)
                            }
                        }
                        .padding(.top, 6)
                    }
                    .accessibilityIdentifier("entry.details")
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let url = document?.url ?? entry.url {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button { openURL(url) } label: { Label("Open Original", systemImage: "safari") }
                        ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                        Button { store.compose(.bookmark); store.composer?.target = url.absoluteString } label: { Label("Bookmark on Your Site", systemImage: "bookmark") }
                            .disabled(store.account == nil)
                    } label: { Label("More", systemImage: "ellipsis.circle") }
                }
            }
        }
        .task { await loadNear() }
        .task {
            guard store.otso.offers("documents"), let client = store.otso.client else { return }
            do {
                let fresh = try await client.document(entry.id)
                document = fresh; savedAt = nil
                SharedStorage.archive.saveDocument(fresh)
            } catch {
                if let saved = SharedStorage.archive.document(entry.id) { document = saved.value; savedAt = saved.savedAt }
                else { problem = error.localizedDescription }
            }
        }
    }

    /// Up to five other records from the same day, the closest in time first, shown in time order.
    private func loadNear() async {
        guard let date = entry.date, store.otso.offers("day"), let client = store.otso.client,
              let day = try? await client.day(date, limit: 12, around: date) else { return }
        near = day.entries
            .filter { $0.id != entry.id && $0.date != nil }
            .sorted { abs($0.date!.timeIntervalSince(date)) < abs($1.date!.timeIntervalSince(date)) }
            .prefix(5)
            .sorted { $0.date! < $1.date! }
    }
}
