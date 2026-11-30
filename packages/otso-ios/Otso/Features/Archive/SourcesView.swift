import SwiftUI
import OtsoKit

/// Every source on the Otso server, with its size, newest entry and last sync. Archiving needs the archive scope.
struct SourcesView: View {
    @Environment(AppStore.self) private var store
    @State private var sources: [OtsoSource] = []
    @State private var loaded = false
    @State private var problem: String?

    private var canArchive: Bool { store.otso.info?.canArchive == true }
    private var active: [OtsoSource] { sources.filter { !$0.archived } }
    private var archived: [OtsoSource] { sources.filter(\.archived) }
    private var attention: [OtsoSource] { active.filter { $0.needsAttention() } }
    /// The rest in groups such as Listening and Messages, the biggest group first.
    private var groups: [(name: String, sources: [OtsoSource])] {
        let fine = active.filter { !$0.needsAttention() }
        return Dictionary(grouping: fine) { $0.category ?? "Other" }
            .map { (name: $0.key, sources: $0.value.sorted { $0.total > $1.total }) }
            .sorted { $0.sources.reduce(0) { $0 + $1.total } > $1.sources.reduce(0) { $0 + $1.total } }
    }

    var body: some View {
        List {
            SyncSection { await load() }
            if !attention.isEmpty {
                Section {
                    ForEach(attention) { row($0) }
                } header: {
                    Label("Needs Attention", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
            }
            ForEach(groups, id: \.name) { group in
                Section {
                    ForEach(group.sources) { row($0) }
                } header: {
                    HStack {
                        Text(group.name)
                        Spacer()
                        Text(group.sources.reduce(0) { $0 + $1.total }.formatted()).monospacedDigit()
                    }
                }
            }
            if !active.isEmpty { Section { } footer: { Text(footer) } }
            if !archived.isEmpty { Section("Archived") { ForEach(archived) { row($0) } } }
        }
        .overlay {
            if !loaded && problem == nil { ProgressView() }
            else if let problem, sources.isEmpty { ContentUnavailableView("Can’t Reach Otso", systemImage: "wifi.exclamationmark", description: Text(problem)) }
        }
        .navigationTitle("Sources")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private var footer: String {
        let total = sources.reduce(0) { $0 + $1.total }
        return "\(total.formatted()) entries in \(sources.count) sources." + (canArchive ? " Swipe to archive a source you no longer use: it stays searchable, and syncs skip it." : "")
    }

    private func row(_ source: OtsoSource) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(source.title).font(.body.weight(.medium))
                Spacer()
                Text(source.total.formatted()).foregroundStyle(.secondary).monospacedDigit()
            }
            if let sync = source.lastSync {
                Group {
                    if sync.ok { Text("Synced \(relative(sync.at))\(sync.device.map { " on \($0)" } ?? "")") }
                    else { Text("Last sync failed \(relative(sync.at)): \(sync.error ?? "unknown error")").foregroundStyle(.red) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            if let days = source.quietDays(), days >= 30, !source.archived {
                Text("Nothing new for \(days.formatted()) days").font(.caption).foregroundStyle(.orange)
            } else if let first = source.firstDate, let last = source.lastDate {
                Text("\(first) to \(last)").font(.caption).foregroundStyle(.tertiary)
            }
        }
        .padding(.vertical, 2)
        .swipeActions {
            if canArchive {
                Button(source.archived ? "Unarchive" : "Archive", systemImage: source.archived ? "tray.and.arrow.up" : "archivebox") {
                    Task { await setArchived(source, !source.archived) }
                }
                .tint(source.archived ? .accentColor : .gray)
            }
        }
    }

    private func relative(_ date: Date?) -> String { date.map { $0.formatted(.relative(presentation: .named)) } ?? "" }

    private func load() async {
        guard let client = store.otso.client else { return }
        do { sources = try await client.sources(); problem = nil } catch { problem = error.localizedDescription }
        loaded = true
    }

    private func setArchived(_ source: OtsoSource, _ value: Bool) async {
        guard let client = store.otso.client else { return }
        do {
            try await client.setArchived(source.name, value)
            if let i = sources.firstIndex(where: { $0.name == source.name }) { sources[i].archived = value }
        } catch { store.error = error.localizedDescription }
    }
}
