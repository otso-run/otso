import SwiftUI
import OtsoKit

/// Everything from one day, in the order it happened. The arrows step to the day before or after.
struct DayView: View {
    @Environment(AppStore.self) private var store
    @State var date: Date
    @State private var day: OtsoDay?
    @State private var problem: String?
    @State private var loadingMore = false

    private var calendar: Calendar { .current }
    private var isToday: Bool { calendar.isDateInToday(date) }

    var body: some View {
        List {
            if let day, !day.sources.isEmpty {
                Section {
                    Text(summary(day)).font(.footnote).foregroundStyle(.secondary)
                }
            }
            if let day {
                Section {
                    ForEach(day.entries) { entry in
                        EntryLink(entry: entry, time: true)
                            .onAppear { if entry.id == day.entries.last?.id { Task { await loadMore() } } }
                    }
                    if day.total > day.entries.count {
                        if loadingMore { ProgressView().frame(maxWidth: .infinity) }
                        else { Button("Show More") { Task { await loadMore() } }.accessibilityIdentifier("day.more") }
                    }
                }
            }
        }
        .overlay {
            if let problem, day == nil {
                ContentUnavailableView {
                    Label("Can’t Reach Otso", systemImage: "wifi.exclamationmark")
                } description: { Text(problem) } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            } else if day == nil {
                ProgressView()
            } else if day?.entries.isEmpty == true {
                ContentUnavailableView("Nothing This Day", systemImage: "calendar", description: Text("otso has nothing from \(date.formatted(.dateTime.month(.wide).day().year()))."))
            }
        }
        .navigationTitle(date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year()))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button("Day Before", systemImage: "chevron.left") { step(-1) }
                    .keyboardShortcut("[", modifiers: .command)
                    .accessibilityIdentifier("day.previous")
                Button("Day After", systemImage: "chevron.right") { step(1) }
                    .keyboardShortcut("]", modifiers: .command)
                    .disabled(isToday)
                    .accessibilityIdentifier("day.next")
            }
        }
        .task(id: calendar.startOfDay(for: date)) { await load() }
        .refreshable { await load() }
    }

    private func step(_ days: Int) {
        guard let next = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: date)), next <= Date() else { return }
        day = nil; problem = nil; date = next
    }

    private func summary(_ day: OtsoDay) -> String {
        let top = day.sources.prefix(4).map { "\($0.source) \($0.count.formatted())" }.joined(separator: ", ")
        return "\(day.total.formatted()) \(day.total == 1 ? "record" : "records") · \(top)"
    }

    /// The next part of a day with more than one page.
    private func loadMore() async {
        guard let current = day, current.total > current.entries.count, !loadingMore, let client = store.otso.client else { return }
        loadingMore = true; defer { loadingMore = false }
        let shown = date
        guard let next = try? await client.day(shown, offset: current.entries.count), shown == date, day?.entries.count == current.entries.count else { return }
        day?.entries += next.entries.filter { e in !current.entries.contains { $0.id == e.id } }
    }

    private func load() async {
        guard let client = store.otso.client else { return }
        do {
            let fresh = try await client.day(date)
            guard !Task.isCancelled else { return }
            day = fresh; problem = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            problem = error.localizedDescription
        }
    }
}
