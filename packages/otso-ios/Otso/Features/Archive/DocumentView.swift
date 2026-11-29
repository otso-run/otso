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

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(document?.title ?? entry.title).font(.title2.weight(.semibold)).textSelection(.enabled)
                HStack(spacing: 6) {
                    Text(entry.source)
                    if let date = document?.date ?? entry.date { Text(date, format: .dateTime.year().month(.wide).day().hour().minute()) }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                if let savedAt {
                    Label("Offline. Saved \(savedAt.formatted(.relative(presentation: .named))).", systemImage: "wifi.slash").font(.footnote).foregroundStyle(.secondary)
                }
                if let document {
                    if !document.content.isEmpty {
                        Text(document.content).textSelection(.enabled)
                    }
                    if !document.details.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(document.details.keys.sorted(), id: \.self) { key in
                                LabeledContent(key, value: document.details[key] ?? "").font(.footnote)
                            }
                        }
                        .padding(.top, 6)
                    }
                } else if let problem {
                    Text(problem).foregroundStyle(.secondary)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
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
}
