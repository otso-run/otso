import SwiftUI
import OtsoKit

/// Starts a sync on the Mac and changes how often it syncs on its own. Shown at the top of Sources.
struct SyncSection: View {
    @Environment(AppStore.self) private var store
    /// Called when a sync finishes, so the source list can reload.
    let finished: () async -> Void
    @State private var run: OtsoSyncRun?
    @State private var schedule: OtsoSchedule?
    @State private var starting = false
    @State private var savingSchedule = false
    @State private var problem: String?

    private var info: OtsoServerInfo? { store.otso.info }
    private var canSync: Bool { info?.canSync == true }
    private var running: Bool { run?.running == true }

    var body: some View {
        if let info, info.has("sync") || info.hasSchedule {
            Section {
                if canSync {
                    Button { Task { await start() } } label: {
                        HStack {
                            Label(running ? "Syncing…" : "Sync Now", systemImage: "arrow.triangle.2.circlepath")
                            Spacer()
                            if running || starting { ProgressView() }
                        }
                    }
                    .disabled(running || starting)
                    .accessibilityIdentifier("sync.now")
                }
                if let run { status(run) }
                if let schedule, schedule.supported { picker(schedule) }
            } header: {
                Text("Sync")
            } footer: {
                if let problem { Text(problem).foregroundStyle(.red) }
                else if !canSync { Text(Device.isMac ? "Pair again (otso pair --open on this Mac) to sync from this Mac." : "Run otso pair on your Mac and scan the new code to sync from this \(Device.name).") }
                else { Text("Runs otso sync on your Mac for the sources chosen there.") }
            }
            .task { await load() }
            .task(id: running) { await follow() }
        }
    }

    @ViewBuilder
    private func status(_ run: OtsoSyncRun) -> some View {
        let last = run.output.last(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty })
        VStack(alignment: .leading, spacing: 2) {
            if run.running {
                Text("Started \(relative(run.startedAt))").font(.subheadline)
            } else if run.ok == true {
                Label("Finished \(relative(run.finishedAt))", systemImage: "checkmark.circle.fill").font(.subheadline).foregroundStyle(.green)
            } else {
                Label("Failed \(relative(run.finishedAt))", systemImage: "exclamationmark.circle.fill").font(.subheadline).foregroundStyle(.red)
            }
            if let last { Text(last).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("sync.status")
    }

    private func picker(_ schedule: OtsoSchedule) -> some View {
        Picker(selection: Binding(get: { schedule.installed ? schedule.everyMinutes ?? 0 : 0 }, set: { value in Task { await setSchedule(value == 0 ? nil : value) } })) {
            Text("Off").tag(0)
            ForEach(choices(schedule), id: \.self) { Text(Self.label($0)).tag($0) }
        } label: {
            HStack {
                Text("Sync Automatically")
                if savingSchedule { ProgressView().padding(.leading, 4) }
            }
        }
        .disabled(info?.canChangeSchedule != true || savingSchedule)
        .accessibilityIdentifier("sync.schedule")
    }

    /// The usual intervals, plus whatever the Mac was set to by hand.
    private func choices(_ schedule: OtsoSchedule) -> [Int] {
        var all = OtsoSchedule.choices
        if let every = schedule.everyMinutes, schedule.installed, !all.contains(every) { all.append(every); all.sort() }
        return all
    }

    static func label(_ minutes: Int) -> String {
        if minutes == 1440 { return "Every Day" }
        if minutes % 60 == 0 { return minutes == 60 ? "Every Hour" : "Every \(minutes / 60) Hours" }
        return "Every \(minutes) Minutes"
    }

    private func relative(_ date: Date?) -> String { date.map { $0.formatted(.relative(presentation: .named)) } ?? "just now" }

    private func load() async {
        guard let client = store.otso.client else { return }
        if info?.has("sync") == true { run = try? await client.syncStatus() }
        if info?.hasSchedule == true {
            do { schedule = try await client.schedule() } catch { problem = error.localizedDescription }
        }
    }

    private func start() async {
        guard let client = store.otso.client else { return }
        starting = true; defer { starting = false }
        do { run = try await client.startSync(); problem = nil }
        catch let error as OtsoError where error.status == 409 { run = try? await client.syncStatus() }
        catch { problem = error.localizedDescription }
    }

    /// Checks every two seconds while a sync runs, then reloads the sources.
    private func follow() async {
        guard running, let client = store.otso.client else { return }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let latest = try? await client.syncStatus() else { continue }
            // Reload first: changing `running` ends this task, and the reload with it.
            if !latest.running { await finished(); run = latest; return }
            run = latest
        }
    }

    private func setSchedule(_ minutes: Int?) async {
        guard let client = store.otso.client else { return }
        savingSchedule = true; defer { savingSchedule = false }
        do { schedule = try await client.setSchedule(everyMinutes: minutes); problem = nil }
        catch { problem = error.localizedDescription }
    }
}
