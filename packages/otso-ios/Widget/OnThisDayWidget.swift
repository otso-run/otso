import SwiftUI
import WidgetKit
import OtsoKit

/// The same day in earlier years, from the paired Otso server, on the Home Screen and Lock Screen.
@main
struct OtsoWidgets: WidgetBundle {
    var body: some Widget { OnThisDayWidget() }
}

struct OnThisDayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OnThisDay", provider: OnThisDayProvider()) { entry in
            OnThisDayView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(URL(string: "otso://archive"))
        }
        .configurationDisplayName("On This Day")
        .description("Something from this day in an earlier year, from your Otso archive.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct OnThisDayEntry: TimelineEntry {
    enum State { case day(OtsoOnThisDay), notPaired, nothing }
    var date: Date
    var state: State
    /// Set when the Mac couldn't be reached and this is the copy saved earlier today.
    var savedAt: Date?
}

struct OnThisDayProvider: TimelineProvider {
    func placeholder(in context: Context) -> OnThisDayEntry { OnThisDayEntry(date: Date(), state: .day(.sample)) }

    func getSnapshot(in context: Context, completion: @escaping (OnThisDayEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)); return }
        Task { completion(await load()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<OnThisDayEntry>) -> Void) {
        Task {
            let entry = await load()
            // Try again in a few hours, and just after midnight, when the day changes.
            let calendar = Calendar.current
            let midnight = calendar.startOfDay(for: calendar.date(byAdding: .day, value: 1, to: entry.date)!).addingTimeInterval(60)
            let next = min(midnight, entry.date.addingTimeInterval(entry.savedAt == nil ? 6 * 3600 : 3600))
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func load(now: Date = Date()) async -> OnThisDayEntry {
        guard let link = OtsoServerLink.saved() else { return OnThisDayEntry(date: now, state: .notPaired) }
        let cache = SharedStorage.archive
        // The token can't be read while the phone is locked, so the saved copy covers that too.
        // The full answer, as the archive asks for, since both share the saved copy.
        if let client = link.client, let fresh = try? await client.onThisDay(now) {
            cache.saveOnThisDay(fresh, now: now)
            return OnThisDayEntry(date: now, state: fresh.highlight == nil ? .nothing : .day(fresh))
        }
        if let saved = cache.onThisDay(for: now) {
            return OnThisDayEntry(date: now, state: saved.value.highlight == nil ? .nothing : .day(saved.value), savedAt: saved.savedAt)
        }
        return OnThisDayEntry(date: now, state: .nothing)
    }
}

struct OnThisDayView: View {
    @Environment(\.widgetFamily) private var family
    let entry: OnThisDayEntry

    var body: some View {
        switch entry.state {
        case .notPaired:
            message("Pair Otso with your Mac to see this day in earlier years.")
        case .nothing:
            message("Nothing from earlier years on this day yet.")
        case .day(let day):
            if let h = day.highlight { highlight(day: day, year: h.year, item: h.entry) } else { message("Nothing from earlier years on this day yet.") }
        }
    }

    private func ago(_ year: Int) -> String {
        let n = Calendar.current.component(.year, from: entry.date) - year
        return n == 1 ? "1 year ago" : "\(n) years ago"
    }

    @ViewBuilder
    private func highlight(day: OtsoOnThisDay, year: Int, item: OtsoEntry) -> some View {
        let title = item.title.isEmpty ? OtsoSnippet.plain(item.snippet) : item.title
        let others = day.years.reduce(0) { $0 + $1.count } - 1
        if family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 1) {
                Text(ago(year)).font(.caption2.weight(.semibold)).widgetAccentable()
                Text(title).font(.caption).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Label("On This Day", systemImage: "calendar").font(.caption2.weight(.semibold)).foregroundStyle(.tint)
                Text(ago(year)).font(.caption).foregroundStyle(.secondary)
                Text(title).font(family == .systemSmall ? .subheadline.weight(.semibold) : .headline).lineLimit(family == .systemSmall ? 4 : 3)
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    Text(item.source)
                    if others > 0 { Text("· \(others) more") }
                    if entry.savedAt != nil { Image(systemName: "wifi.slash").accessibilityLabel("Offline") }
                }
                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func message(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if family != .accessoryRectangular { Label("On This Day", systemImage: "calendar").font(.caption2.weight(.semibold)).foregroundStyle(.tint) }
            Text(text).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

#Preview(as: .systemSmall) { OnThisDayWidget() } timeline: { OnThisDayEntry(date: Date(), state: .day(.sample)) }
