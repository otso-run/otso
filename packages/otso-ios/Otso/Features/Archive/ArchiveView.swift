import SwiftUI
import WidgetKit
import OtsoKit

/// Everything on the paired Otso server: search, the same day in earlier years, and sources.
struct ArchiveView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// Off in the Vault tab where the Search tab has the field.
    var searchField = true
    /// The Search tab: saved searches and results, without the Vault's home.
    var searchOnly = false
    @State private var ownQuery = ""
    /// The Search tab's words live in the store, where its field is; the Vault keeps its own.
    private var query: String {
        get { searchOnly ? store.searchQuery : ownQuery }
        nonmutating set { if searchOnly { store.searchQuery = newValue } else { ownQuery = newValue } }
    }
    @State private var page: OtsoSearchPage?
    @State private var results: [OtsoEntry] = []
    @State private var searching = false
    @State private var loadingMore = false
    /// Filters on a search: one source, one month, and the order.
    @State private var source: String?
    @State private var month: String?
    /// The selection `page` was fetched for, so a later page never mixes in another one.
    @State private var pageKey: SearchKey?
    @State private var sort: OtsoSort = .relevance
    /// The unfiltered search's sources, so the chips stay put while one is picked.
    @State private var facets: [OtsoFacet] = []
    @State private var total = 0
    @State private var timeline: OtsoTimeline?
    @State private var day: OtsoOnThisDay?
    /// The Vault home: today so far and yesterday, when the server offers whole days.
    @State private var today: OtsoDay?
    @State private var yesterday: OtsoDay?
    @State private var problem: String?
    /// When the Mac can't be reached: when what's shown was saved.
    @State private var offlineSince: Date?
    /// The last request failed, whether or not anything saved could stand in.
    @State private var unreachable = false

    private var server: OtsoServerStore { store.otso }
    private var cache: OtsoArchiveCache { SharedStorage.archive }
    private var savedSearches: [String] { Array(cache.savedSearches().prefix(8)) }
    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if let offlineSince {
                Section {
                    Label("Offline. Showing what was saved \(offlineSince.formatted(.relative(presentation: .named))).", systemImage: "wifi.slash")
                        .font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier("archive.offline")
                }
            }
            if trimmed.isEmpty {
                if searchOnly || unreachable || offlineSince != nil, !savedSearches.isEmpty {
                    Section("Saved Searches") {
                        ForEach(savedSearches, id: \.self) { q in Button(q) { query = q } }
                    }
                }
                if !searchOnly, let today, !today.entries.isEmpty {
                    Section {
                        NavigationLink { DayView(date: Date()) } label: { TodayTiles(day: today) }
                            .accessibilityIdentifier("vault.today")
                    } header: {
                        Text("Today · \(Date().formatted(.dateTime.weekday(.wide).month(.abbreviated).day()))")
                    }
                }
                if !searchOnly, server.offers("sources") {
                    Section {
                        NavigationLink { SourcesView() } label: { Label("Sources", systemImage: "tray.2") }
                            .accessibilityIdentifier("archive.sources")
                    }
                }
                if !searchOnly, server.offers("on-this-day"), let day {
                    ForEach(day.years.reversed()) { year in
                        Section {
                            ForEach(year.entries) { EntryLink(entry: $0) }
                            if year.count > year.entries.count {
                                if server.offers("day"), let date = Calendar.current.date(byAdding: .year, value: year.year - Calendar.current.component(.year, from: Date()), to: Date()) {
                                    NavigationLink("See All \(year.count.formatted()) That Day") { DayView(date: date) }
                                } else {
                                    Text("\(year.count - year.entries.count) more that day").font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        } header: {
                            Text(yearTitle(year.year, count: year.count))
                        }
                    }
                }
                if !searchOnly, let yesterday, !yesterday.entries.isEmpty {
                    Section("Yesterday") {
                        ForEach(yesterday.entries.suffix(5).reversed()) { EntryLink(entry: $0, time: true) }
                        if yesterday.total > 5 {
                            NavigationLink("See All \(yesterday.total.formatted())") { DayView(date: Self.yesterdayDate) }
                                .accessibilityIdentifier("vault.yesterday")
                        }
                    }
                }
            } else {
                if !facets.isEmpty {
                    Section {
                        SourceChips(facets: facets, total: total, selected: $source)
                        if let timeline, timeline.perMonth.count > 1 {
                            TimelineStrip(months: timeline.perMonth, selected: $month)
                        }
                        Picker("Order", selection: $sort) {
                            Text("Best Match").tag(OtsoSort.relevance)
                            Text("Newest").tag(OtsoSort.newest)
                            Text("Oldest").tag(OtsoSort.oldest)
                        }
                        .accessibilityIdentifier("search.sort")
                    } footer: {
                        if let page { Text(summary(page)) }
                    }
                }
                if sort == .relevance {
                    Section {
                        ForEach(results) { row($0) }
                        if loadingMore { ProgressView().frame(maxWidth: .infinity) }
                    }
                } else {
                    // In date order, the results fall into days.
                    ForEach(Self.days(results), id: \.day) { group in
                        Section {
                            ForEach(group.entries) { row($0, time: group.day != nil) }
                        } header: {
                            if let day = group.day {
                                if server.offers("day") {
                                    NavigationLink { DayView(date: day) } label: { Text(day, format: .dateTime.weekday(.wide).month(.wide).day().year()) }
                                } else {
                                    Text(day, format: .dateTime.weekday(.wide).month(.wide).day().year())
                                }
                            } else {
                                Text("No Date")
                            }
                        }
                    }
                    if loadingMore { ProgressView().frame(maxWidth: .infinity) }
                }
            }
        }
        .overlay { overlay }
        .navigationTitle(searchOnly ? "Search" : "Vault")
        .modifier(SearchField(enabled: searchField && !searchOnly, text: Binding(get: { query }, set: { query = $0 }),
                              focused: Binding(get: { store.searchFocused }, set: { store.searchFocused = $0 })))
        .toolbar {
            // On an iPhone with iOS 26, Capture is in the glass bar above the tabs instead.
            if server.canCapture, !searchOnly, !showsActionBar(sizeClass) {
                ToolbarItem(placement: .primaryAction) {
                    Button("Capture", systemImage: "square.and.pencil") { store.capturing = true }
                        .accessibilityIdentifier("archive.capture")
                }
            }
        }
        .task(id: currentKey) { await search() }
        .task(id: trimmed) { await loadTimeline() }
        .onChange(of: trimmed) { source = nil; month = nil }
        .task { await loadDay() }
        // Again once the server says what it offers: before that, whole days aren't assumed.
        .task(id: server.info) { await loadDays() }
        .task { if server.info == nil { await server.refresh() } }
        .refreshable { await server.refresh(); await loadDay(); await loadDays(); await search() }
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
        } else if searchOnly, trimmed.isEmpty, savedSearches.isEmpty {
            ContentUnavailableView("Search Everything", systemImage: "magnifyingglass", description: Text("Notes, messages, pages you visited, music, and every other source otso keeps."))
        } else if !searchOnly, trimmed.isEmpty, let day, day.years.isEmpty, today?.entries.isEmpty ?? true, yesterday?.entries.isEmpty ?? true {
            ContentUnavailableView("Nothing on This Day", systemImage: "calendar", description: Text("Nothing from earlier years on \(Date().formatted(.dateTime.month(.wide).day())) yet. Search above to find anything."))
        }
    }

    private func yearTitle(_ year: Int, count: Int) -> String {
        let ago = Calendar.current.component(.year, from: Date()) - year
        return "\(String(year)) · \(ago == 1 ? "1 year ago" : "\(ago) years ago") · \(count == 1 ? "1 record" : "\(count.formatted()) records")"
    }

    private static var yesterdayDate: Date { Calendar.current.date(byAdding: .day, value: -1, to: Date()) ?? Date() }

    /// Today so far and yesterday. Not saved for offline: they change through the day.
    private func loadDays() async {
        guard !searchOnly, server.offers("day"), let client = server.client else { return }
        async let now = try? client.day(Date())
        async let before = try? client.day(Self.yesterdayDate, limit: 5, latest: true)
        let (t, y) = await (now, before)
        if let t { today = t }
        if let y { yesterday = y }
    }

    private func summary(_ page: OtsoSearchPage) -> String {
        let top = page.facets.prefix(3).map { "\($0.source) \($0.count.formatted())" }.joined(separator: ", ")
        return "\(page.total.formatted()) results · \(top)"
    }

    private func loadDay() async {
        guard !searchOnly, server.offers("on-this-day"), let client = server.client else { return }
        // Today's saved answer shows at once; the fresh one replaces it.
        if day == nil, let saved = cache.onThisDay() { day = saved.value }
        do {
            let fresh = try await client.onThisDay()
            day = fresh; problem = nil; offlineSince = nil; unreachable = false
            cache.saveOnThisDay(fresh)
            WidgetCenter.shared.reloadTimelines(ofKind: "OnThisDay")
        } catch {
            unreachable = true
            if let saved = cache.onThisDay() { day = saved.value; offlineSince = saved.savedAt }
            else if day == nil { problem = error.localizedDescription }
        }
    }

    private func row(_ entry: OtsoEntry, time: Bool = false) -> some View {
        EntryLink(entry: entry, time: time)
            .onAppear { if entry.id == results.last?.id { Task { await loadMore() } } }
    }

    /// Consecutive results from the same day, in the order they came.
    static func days(_ entries: [OtsoEntry]) -> [(day: Date?, entries: [OtsoEntry])] {
        var out: [(day: Date?, entries: [OtsoEntry])] = []
        for e in entries {
            let day = e.date.map { Calendar.current.startOfDay(for: $0) }
            if let last = out.last, last.day == day { out[out.count - 1].entries.append(e) } else { out.append((day, [e])) }
        }
        return out
    }

    private var currentKey: SearchKey { SearchKey(query: trimmed, source: source, month: month, sort: sort) }

    private var filtered: Bool { source != nil || month != nil || sort != .relevance }

    private func loadTimeline() async {
        guard !trimmed.isEmpty, server.offers("timeline"), let client = server.client else { timeline = nil; return }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        timeline = try? await client.timeline(trimmed)
    }

    private func search() async {
        let q = trimmed
        guard !q.isEmpty, let client = server.client else { page = nil; pageKey = nil; results = []; facets = []; return }
        // Wait for typing to pause; a new keystroke cancels this task.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        searching = true; defer { searching = false }
        let key = currentKey
        do {
            let next = try await client.search(q, sources: source.map { [$0] } ?? [], from: month, to: month, sort: sort)
            guard !Task.isCancelled else { return }
            page = next; pageKey = key; results = next.results; problem = nil; offlineSince = nil; unreachable = false
            if source == nil, month == nil { facets = next.facets; total = next.total }
            if !filtered { cache.saveSearch(next) }
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            unreachable = true
            if !filtered, let saved = cache.search(q) { page = saved.value; pageKey = key; results = saved.value.results; facets = saved.value.facets; total = saved.value.total; offlineSince = saved.savedAt; problem = nil }
            else { problem = error.localizedDescription; results = [] }
        }
    }

    private func loadMore() async {
        // Only the selection the shown page came from, and only while it is still the one on screen.
        guard offlineSince == nil, let page, let key = pageKey, key == currentKey, let offset = page.nextOffset, !loadingMore, let client = server.client else { return }
        loadingMore = true; defer { loadingMore = false }
        if let next = try? await client.search(key.query, sources: key.source.map { [$0] } ?? [], from: key.month, to: key.month, sort: key.sort, offset: offset),
           key == currentKey, pageKey == key {
            self.page = next
            results += next.results.filter { r in !results.contains { $0.id == r.id } }
        }
    }
}

/// `.searchable` only where this screen has its own field.
private struct SearchField: ViewModifier {
    let enabled: Bool
    @Binding var text: String
    @Binding var focused: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if enabled { content.searchable(text: $text, isPresented: $focused, prompt: "Search everything") } else { content }
    }
}

/// A result row that opens the whole entry.
struct EntryLink: View {
    let entry: OtsoEntry
    /// Show the time of day instead of the date, in a list of one day.
    var time = false
    var body: some View {
        NavigationLink { DocumentView(entry: entry) } label: { EntryRow(entry: entry, time: time) }
    }
}

struct EntryRow: View {
    let entry: OtsoEntry
    var time = false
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
                if let date = entry.date {
                    if time { Text(date, format: .dateTime.hour().minute()) }
                    else { Text(date, format: .dateTime.year().month(.abbreviated).day()) }
                }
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

/// Today so far, a tile for each of the busiest sources.
struct TodayTiles: View {
    let day: OtsoDay

    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            ForEach(day.sources.prefix(4), id: \.source) { facet in
                VStack(alignment: .leading, spacing: 2) {
                    Text(facet.source).font(.caption.weight(.semibold)).foregroundStyle(.tint).lineLimit(1)
                    Text(facet.count == 1 ? "1 record" : "\(facet.count.formatted()) records")
                        .font(.headline).lineLimit(1).minimumScaleFactor(0.8)
                    Text(day.entries.last(where: { $0.source == facet.source }).map { $0.title.isEmpty ? OtsoSnippet.plain($0.snippet) : $0.title } ?? " ")
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                .frame(maxWidth: .infinity, minHeight: 64, alignment: .topLeading)
                .padding(10)
                .background(Color(uiColor: .tertiarySystemFill), in: .rect(cornerRadius: 12))
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Today so far: \(day.total) records")
    }
}

private struct SearchKey: Hashable { var query: String; var source: String?; var month: String?; var sort: OtsoSort }

/// One chip per source in the results; tap one to see only it, tap All for everything again.
struct SourceChips: View {
    let facets: [OtsoFacet]
    let total: Int
    @Binding var selected: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("All", count: total, on: selected == nil) { selected = nil }
                    .accessibilityIdentifier("search.chip.all")
                ForEach(facets, id: \.source) { facet in
                    chip(facet.source, count: facet.count, on: selected == facet.source) {
                        selected = selected == facet.source ? nil : facet.source
                    }
                    .accessibilityIdentifier("search.chip.\(facet.source)")
                }
            }
            .padding(.vertical, 2)
        }
        .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
    }

    @ViewBuilder private func chip(_ title: String, count: Int, on: Bool, action: @escaping () -> Void) -> some View {
        let label = Text("\(title) \(Text(count.formatted()).foregroundStyle(on ? .primary : .secondary))")
        if on {
            Button(action: action) { label }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.small)
                .accessibilityAddTraits(.isSelected)
        } else {
            Button(action: action) { label }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(.secondary)
        }
    }
}

/// A bar for each month with matches; tap one to see only that month.
struct TimelineStrip: View {
    let months: [OtsoTimeline.Month]
    @Binding var selected: String?

    private var peak: Int { max(months.map(\.count).max() ?? 1, 1) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            GeometryReader { geo in
                HStack(alignment: .bottom, spacing: months.count > 120 ? 0 : 1) {
                    ForEach(months) { m in
                        Rectangle()
                            .fill(m.month == selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.tint.opacity(selected == nil ? 0.6 : 0.25)))
                            .frame(maxWidth: .infinity)
                            .frame(height: m.count == 0 ? 1 : max(3, geo.size.height * CGFloat(m.count) / CGFloat(peak)))
                    }
                }
                .frame(maxHeight: .infinity, alignment: .bottom)
                .contentShape(.rect)
                .onTapGesture { point in
                    let i = min(max(Int(point.x / geo.size.width * CGFloat(months.count)), 0), months.count - 1)
                    let m = months[i]
                    guard m.count > 0 else { return }
                    selected = selected == m.month ? nil : m.month
                }
            }
            .frame(height: 44)
            .accessibilityElement()
            .accessibilityLabel("Timeline")
            .accessibilityValue(selected.map(Self.title) ?? "\(Self.title(months.first!.month)) to \(Self.title(months.last!.month))")
            .accessibilityAdjustableAction { direction in
                let busy = months.filter { $0.count > 0 }.map(\.month)
                guard !busy.isEmpty else { return }
                let at = selected.flatMap { busy.firstIndex(of: $0) }
                switch direction {
                case .increment: selected = busy[at.map { min($0 + 1, busy.count - 1) } ?? 0]
                case .decrement: selected = busy[at.map { max($0 - 1, 0) } ?? busy.count - 1]
                @unknown default: break
                }
            }
            .accessibilityIdentifier("search.timeline")

            HStack {
                if let selected, let m = months.first(where: { $0.month == selected }) {
                    Text("\(Self.title(selected)) · \(m.count.formatted())").foregroundStyle(.primary)
                    Spacer()
                    Button("Clear Month", systemImage: "xmark.circle.fill") { self.selected = nil }
                        .labelStyle(.iconOnly)
                        .accessibilityIdentifier("search.timeline.clear")
                } else {
                    Text(String(months.first!.month.prefix(4)))
                    Spacer()
                    Text(String(months.last!.month.prefix(4)))
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .buttonStyle(.borderless)
        .padding(.vertical, 4)
    }

    static func title(_ month: String) -> String {
        var c = DateComponents(); c.year = Int(month.prefix(4)); c.month = Int(month.suffix(2)); c.day = 1
        guard let date = Calendar.current.date(from: c) else { return month }
        return date.formatted(.dateTime.month(.abbreviated).year())
    }
}
