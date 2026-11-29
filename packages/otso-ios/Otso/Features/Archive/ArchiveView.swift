import SwiftUI
import OtsoKit

/// Everything on the paired Otso server: search, the same day in earlier years, and sources.
struct ArchiveView: View {
    @Environment(AppStore.self) private var store
    @State private var query = ""
    @State private var page: OtsoSearchPage?
    @State private var results: [OtsoEntry] = []
    @State private var searching = false
    @State private var loadingMore = false
    @State private var day: OtsoOnThisDay?
    @State private var problem: String?
    @State private var capturing = false

    private var server: OtsoServerStore { store.otso }
    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if trimmed.isEmpty {
                if server.offers("sources") {
                    Section {
                        NavigationLink { SourcesView() } label: { Label("Sources", systemImage: "tray.2") }
                            .accessibilityIdentifier("archive.sources")
                    }
                }
                if server.offers("on-this-day"), let day {
                    ForEach(day.years.reversed()) { year in
                        Section {
                            ForEach(year.entries) { EntryLink(entry: $0) }
                            if year.count > year.entries.count {
                                Text("\(year.count - year.entries.count) more that day").font(.footnote).foregroundStyle(.secondary)
                            }
                        } header: {
                            Text(yearTitle(year.year))
                        }
                    }
                }
            } else {
                if let page, !page.facets.isEmpty {
                    Section { Text(summary(page)).font(.footnote).foregroundStyle(.secondary) }
                }
                Section {
                    ForEach(results) { entry in
                        EntryLink(entry: entry)
                            .onAppear { if entry.id == results.last?.id { Task { await loadMore() } } }
                    }
                    if loadingMore { ProgressView().frame(maxWidth: .infinity) }
                }
            }
        }
        .overlay { overlay }
        .navigationTitle("Archive")
        .searchable(text: $query, prompt: "Search everything")
        .toolbar {
            if server.canCapture {
                ToolbarItem(placement: .primaryAction) {
                    Button("Capture", systemImage: "square.and.pencil") { capturing = true }
                        .accessibilityIdentifier("archive.capture")
                }
            }
        }
        .sheet(isPresented: $capturing) { CaptureView() }
        .task(id: trimmed) { await search() }
        .task { await loadDay() }
        .task { if server.info == nil { await server.refresh() } }
        .refreshable { await server.refresh(); await loadDay(); await search() }
    }

    @ViewBuilder private var overlay: some View {
        if let problem, results.isEmpty, day == nil || !trimmed.isEmpty {
            ContentUnavailableView {
                Label("Can’t Reach Otso", systemImage: "wifi.exclamationmark")
            } description: {
                Text(problem)
            } actions: {
                Button("Try Again") { Task { await loadDay(); await search() } }
            }
        } else if !trimmed.isEmpty, results.isEmpty {
            if searching { ProgressView() } else if page != nil { ContentUnavailableView.search(text: trimmed) }
        } else if trimmed.isEmpty, let day, day.years.isEmpty {
            ContentUnavailableView("Nothing on This Day", systemImage: "calendar", description: Text("Nothing from earlier years on \(Date().formatted(.dateTime.month(.wide).day())) yet. Search above to find anything."))
        }
    }

    private func yearTitle(_ year: Int) -> String {
        let ago = Calendar.current.component(.year, from: Date()) - year
        return "\(String(year)) · \(ago == 1 ? "1 year ago" : "\(ago) years ago")"
    }

    private func summary(_ page: OtsoSearchPage) -> String {
        let top = page.facets.prefix(3).map { "\($0.source) \($0.count.formatted())" }.joined(separator: ", ")
        return "\(page.total.formatted()) results · \(top)"
    }

    private func loadDay() async {
        guard server.offers("on-this-day"), let client = server.client else { return }
        do { day = try await client.onThisDay(); problem = nil }
        catch { if day == nil { problem = error.localizedDescription } }
    }

    private func search() async {
        let q = trimmed
        guard !q.isEmpty, let client = server.client else { page = nil; results = []; return }
        // Wait for typing to pause; a new keystroke cancels this task.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        searching = true; defer { searching = false }
        do {
            let next = try await client.search(q)
            guard !Task.isCancelled else { return }
            page = next; results = next.results; problem = nil
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription; results = [] }
        }
    }

    private func loadMore() async {
        guard let page, let offset = page.nextOffset, !loadingMore, let client = server.client else { return }
        loadingMore = true; defer { loadingMore = false }
        if let next = try? await client.search(page.query, offset: offset), next.query == trimmed {
            self.page = next
            results += next.results.filter { r in !results.contains { $0.id == r.id } }
        }
    }
}

/// A result row that opens the whole entry.
struct EntryLink: View {
    let entry: OtsoEntry
    var body: some View {
        NavigationLink { DocumentView(entry: entry) } label: { EntryRow(entry: entry) }
    }
}

struct EntryRow: View {
    let entry: OtsoEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(entry.title.isEmpty ? OtsoSnippet.plain(entry.snippet) : entry.title)
                .font(.body.weight(.medium))
                .lineLimit(2)
            if !entry.snippet.isEmpty, !entry.title.isEmpty {
                Text(Self.highlighted(entry.snippet))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
            HStack(spacing: 6) {
                Text(entry.source)
                if let date = entry.date { Text(date, format: .dateTime.year().month(.abbreviated).day()) }
            }
            .font(.caption)
            .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    static func highlighted(_ snippet: String) -> AttributedString {
        OtsoSnippet.parts(snippet).reduce(into: AttributedString()) { text, part in
            var run = AttributedString(part.text)
            if part.highlighted { run.font = .subheadline.weight(.semibold); run.foregroundColor = .primary }
            text += run
        }
    }
}
