import SwiftUI
import Observation
import OtsoKit
import OtsoDrafts

/// Drafts through the person's own drafts hub (packages/otso-drafts-hub): every device keeps each draft as an
/// Automerge document, changes merge instead of making copies, and a draft open on two devices updates live as
/// either one types. It signs in with the site's token, so it never asks for a sign-in of its own. When it's on,
/// the hub keeps the GitHub copy and this device's own GitHub sync rests.
@MainActor @Observable
final class DraftHubState {
    /// The signed-in site. Set by the app.
    @ObservationIgnored var account: () -> Account? = { nil }
    /// The draft open in the composer, which the live session keeps up to date instead. Set by the app.
    @ObservationIgnored var openDraft: () -> UUID? = { nil }
    /// Called after drafts were added, changed or removed from the hub. Set by the app.
    @ObservationIgnored var pulled: () -> Void = {}

    private(set) var url: String? = SharedStorage.defaults.string(forKey: "draftHub")
    private(set) var syncing = false
    private(set) var synced: Date? = SharedStorage.defaults.object(forKey: "draftHubSynced") as? Date
    private(set) var problem: String?
    /// The open draft is connected for live editing.
    private(set) var live = false

    var isOn: Bool { url != nil && account() != nil }

    @ObservationIgnored private var engine: (key: String, sync: DraftHubSync)?
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var again = false
    @ObservationIgnored private var events: HubSocket?
    @ObservationIgnored private var listening = false
    /// Bumped when the address changes, so a round still running for the old hub changes nothing here.
    @ObservationIgnored private var generation = 0

    static let store = FileDraftDocStore(folder: SharedStorage.root.appendingPathComponent("DraftDocs"))

    private func client(_ address: String) -> DraftHub {
        let me = account()?.me.absoluteString
        return DraftHub(url: address, token: { me.flatMap { try? Keychain.token(for: $0) } })
    }

    /// The sync engine for this address and site. Signing in to another site makes a new one, since the client
    /// reads that site's token.
    private func hub() -> DraftHubSync? {
        guard let address = url else { return nil }
        let key = address + " " + (account()?.me.absoluteString ?? "")
        if let engine, engine.key == key { return engine.sync }
        let sync = DraftHubSync(hub: client(address), store: DraftHubState.store)
        engine = (key, sync)
        return sync
    }

    func setURL(_ value: String?) {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let next = trimmed.isEmpty ? nil : DraftHub.normalize(trimmed)
        guard next != url else { return }
        if let next {
            guard let parsed = URL(string: next), ["https", "http"].contains(parsed.scheme ?? ""), parsed.host != nil else {
                problem = "That isn’t a web address this device can reach."
                return
            }
            SharedStorage.defaults.set(next, forKey: "draftHub")
        } else {
            SharedStorage.defaults.removeObject(forKey: "draftHub")
        }
        url = next
        problem = nil
        generation += 1
        pending?.cancel(); pending = nil
        syncing = false
        again = false
        engine = nil
        stopListening()
        if next != nil { schedule(); listen() }
    }

    /// A draft was deleted or posted here.
    func deleted(_ id: UUID, posted: Bool = false) { if isOn { hub()?.deleted(id, posted: posted) } }

    /// Syncs soon; several changes in a row make one pass.
    func schedule(after delay: Duration = .milliseconds(800)) {
        guard isOn else { return }
        if syncing { again = true; return }
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.run()
        }
    }

    private func run() async {
        guard let sync = hub(), !syncing else { return }
        let round = generation
        syncing = true
        let background = UIApplication.shared.beginBackgroundTask(withName: "Drafts hub")
        defer {
            // A round for an address since changed leaves the flags to the rounds that followed it.
            if round == generation { syncing = false }
            UIApplication.shared.endBackgroundTask(background)
            if again { again = false; schedule() }
        }
        do {
            let local = try SharedStorage.drafts.load()
            _ = try await sync.sync(local, open: openDraft()) { [weak self] change in
                guard let self, round == self.generation else { return false }
                return self.apply(change)
            }
            guard round == generation else { return }
            problem = nil
            synced = Date(); SharedStorage.defaults.set(synced, forKey: "draftHubSynced")
        } catch is CancellationError {
        } catch {
            if round == generation { problem = error.localizedDescription }
        }
    }

    /// Makes one change from the hub on this device, unless the draft changed here while the round ran or is open in
    /// the composer. Then it waits, and the next round merges again.
    private func apply(_ change: DraftHubSync.Change) -> Bool {
        if openDraft() == change.id { return false }
        guard let stored = try? SharedStorage.drafts.load() else { return false }
        guard stored.first(where: { $0.id == change.id }) == change.previous else { return false }
        do {
            switch change {
            case .save(let draft, _): try SharedStorage.drafts.save(draft)
            case .remove(let id, _): try SharedStorage.drafts.delete(id)
            case .replace(let draft, let previous):
                // The hub's id for the same draft: saved first, so the draft is never missing.
                if openDraft() == draft.id { return false }
                try SharedStorage.drafts.save(draft)
                try SharedStorage.drafts.delete(previous.id)
            }
        } catch { return false }
        pulled()
        return true
    }

    // MARK: Every device hears when any draft changes, while the app is open.

    func listen() {
        listening = true
        guard isOn, events == nil, let url else { return }
        let hub = client(url)
        guard let address = hub.eventsURL(), let protocols = hub.socketProtocols else { return }
        var handlers = HubSocket.Events()
        handlers.text = { [weak self] socket, text in
            guard let self, self.events === socket else { return }
            // The draft open in the composer comes over its own socket; its typing needs no round.
            if let open = self.openDraft(), DraftHubState.changedDraft(text) == open { return }
            self.schedule(after: .milliseconds(300))
        }
        handlers.closed = { [weak self] socket, _ in
            guard let self, self.events === socket else { return }
            self.events = nil
            guard self.listening else { return }
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(15))
                if self?.listening == true { self?.listen() }
            }
        }
        events = HubSocket(url: address, protocols: protocols, events: handlers)
    }

    /// The draft an events message names: `{"type":"changed","draft":{"id":…}}`.
    static func changedDraft(_ text: String) -> UUID? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let draft = object["draft"] as? [String: Any], let id = draft["id"] as? String else { return nil }
        return UUID(uuidString: id)
    }

    func stopListening() {
        listening = false
        events?.close()
        events = nil
    }

    /// Live editing for the draft open in the composer. `arrived` gets the draft as it reads after another device's
    /// change, and `others` where the other devices with it open have their carets.
    func connect(_ draft: Draft, current: @escaping () -> Draft, arrived: @escaping (Draft) -> Void,
                 others: @escaping ([OtherCursor]) -> Void = { _ in }) -> Live? {
        guard isOn, let sync = hub(), let url else { return nil }
        return Live(state: self, sync: sync, hub: client(url), id: draft.id, current: current, arrived: arrived, others: others)
    }

    fileprivate func setLive(_ value: Bool) { live = value }
    fileprivate func report(_ message: String) { problem = message }

    @MainActor
    final class Live {
        private weak var state: DraftHubState?
        private let sync: DraftHubSync
        private let hub: DraftHub
        private let id: UUID
        private let current: () -> Draft
        private let arrived: (Draft) -> Void
        private let others: ([OtherCursor]) -> Void
        private var socket: HubSocket?
        private var open = true
        private var delay: Duration = .seconds(1)
        /// Made once the draft reaches the hub, from the document as the composer then shows it.
        private var session: LiveDraft?
        private let initial: Draft
        /// What each other device with the draft open last said about its caret, by the hub's name for it.
        private var presences: [String: Presence] = [:]
        /// This device's caret in the body, once the person has put it there.
        private var caret: Int?
        private var sharing: Task<Void, Never>?
        /// The last presence frame sent on this socket, so an unchanged caret isn't sent again.
        private var shared: String?

        init(state: DraftHubState, sync: DraftHubSync, hub: DraftHub, id: UUID, current: @escaping () -> Draft,
             arrived: @escaping (Draft) -> Void, others: @escaping ([OtherCursor]) -> Void) {
            self.state = state; self.sync = sync; self.hub = hub; self.id = id; self.current = current; self.arrived = arrived; self.others = others
            initial = current()
            // A new, empty draft, or a post opened for editing but not yet changed, only reaches the hub once something
            // is typed into it.
            let saved = (try? SharedStorage.drafts.load())?.contains(where: { $0.id == id }) ?? false
            if !DraftDocs.isEmpty(sync.document(id)) || (!initial.isBlank && saved) { start() }
        }

        private func start() {
            // Edits made here while away go in, and what other devices wrote since comes back.
            if let newer = try? sync.open(current()) { arrived(newer) }
            session = LiveDraft(id: id, doc: sync.document(id)) { [weak self] message in self?.socket?.send(message) }
            connect()
        }

        /// Writes what the composer shows, and shows what the document holds beyond it.
        private func write(_ draft: Draft? = nil) {
            if let newer = try? session?.edit(draft ?? current()) { arrived(newer) }
            if !presences.isEmpty { placeOthers() }
        }

        private func connect() {
            guard open, let address = hub.socketURL(id), let protocols = hub.socketProtocols else { return }
            var handlers = HubSocket.Events()
            handlers.opened = { [weak self] socket in
                guard let self, self.socket === socket else { return }
                self.delay = .seconds(1)
                self.state?.setLive(true)
                // The hub forgets a device's caret with its socket, so it is told again.
                self.shared = nil
                self.share()
            }
            handlers.data = { [weak self] socket, data in
                guard let self, self.socket === socket else { return }
                // Typing not yet written goes in first, so the merge keeps it.
                self.write()
                if let newer = try? self.session?.receive(data, local: self.current()) { self.arrived(newer) }
                // A cursor another device sent may point at a character that only just arrived.
                if !self.presences.isEmpty { self.placeOthers() }
            }
            handlers.text = { [weak self] socket, text in
                guard let self, self.socket === socket, let presence = Presence.parse(text) else { return }
                if presence.gone { self.presences[presence.peer] = nil } else { self.presences[presence.peer] = presence }
                self.placeOthers()
            }
            handlers.closed = { [weak self] socket, status in
                guard let self, self.socket === socket else { return }
                self.dropped(status)
            }
            socket = HubSocket(url: address, protocols: protocols, events: handlers)
            // What was typed while offline goes first; the socket sends once it opens.
            write()
            session?.connected()
        }

        private func dropped(_ status: Int?) {
            socket = nil
            state?.setLive(false)
            forgetOthers()
            if status == 401 || status == 403 { state?.report(DraftHubSignIn().localizedDescription); return }
            guard open else { return }
            let wait = delay
            delay = min(delay * 2, .seconds(30))
            Task { [weak self] in
                try? await Task.sleep(for: wait)
                guard let self, self.open, self.socket == nil else { return }
                self.connect()
            }
        }

        /// The composer saved `draft` to the device. The document and its base are saved with it, so that after the app
        /// is stopped the saved draft and the document still agree.
        func saved(_ draft: Draft) {
            guard open, let session, let base = try? session.snapshot(draft) else { return }
            sync.keep(id, inSync: socket?.isOpen == true && session.inSync, base: base)
        }

        // MARK: Cursors

        /// This device's caret moved to `offset`, in UTF-16 units into the body. The others hear of it once it has
        /// been still for a moment.
        func caretMoved(_ offset: Int) {
            guard open else { return }
            caret = offset
            guard sharing == nil else { return }
            sharing = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(200))
                guard let self, !Task.isCancelled else { return }
                self.sharing = nil
                self.share()
            }
        }

        /// Tells the other devices where this device's caret is.
        private func share() {
            guard open, let caret, let socket, socket.isOpen, let session else { return }
            // The typing goes first, so the cursor points at a character the others will have.
            write()
            let message = session.presence(caret: caret, in: current().content, name: DeviceName.current)
            guard message != shared else { return }
            shared = message
            socket.send(message)
        }

        /// Places every other device's caret in the body as the composer shows it now.
        private func placeOthers() {
            guard let session else { return }
            let shown = current().content
            let placed = presences.values.compactMap { presence -> OtherCursor? in
                guard let offset = session.place(presence, in: shown) else { return nil }
                return OtherCursor(id: presence.peer, name: presence.name, offset: offset)
            }
            others(placed.sorted { $0.id < $1.id })
        }

        private func forgetOthers() {
            presences = [:]
            shared = nil
            others([])
        }

        /// A change typed here.
        func edit(_ draft: Draft) {
            guard open else { return }
            if session == nil {
                if draft.isBlank || draft == initial { return }
                start()
            }
            write(draft)
        }

        func close() {
            guard open else { return }
            open = false
            guard let session else { return }
            // The composer saves what it shows as it closes; the base is the document holding exactly that.
            let base = try? session.snapshot(current())
            let inSync = socket?.isOpen == true && session.inSync
            sharing?.cancel()
            sharing = nil
            socket?.close()
            socket = nil
            forgetOthers()
            state?.setLive(false)
            if let base { sync.keep(id, inSync: inSync, base: base) }
        }
    }
}

/// A WebSocket to the hub, signed in with the `otso-drafts` subprotocols. Every callback comes on the main actor and
/// names the socket, so its owner can tell a current socket from one it has replaced.
@MainActor
final class HubSocket {
    struct Events {
        var opened: (HubSocket) -> Void = { _ in }
        var data: (HubSocket, Data) -> Void = { _, _ in }
        var text: (HubSocket, String) -> Void = { _, _ in }
        /// The socket closed or failed, with the HTTP status when the hub refused it.
        var closed: (HubSocket, Int?) -> Void = { _, _ in }
    }

    private let task: URLSessionWebSocketTask
    private let session: URLSession
    private var events: Events
    private var closed = false
    private(set) var isOpen = false

    init(url: URL, protocols: [String], events: Events) {
        self.events = events
        let delegate = Delegate()
        session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: .main)
        task = session.webSocketTask(with: url, protocols: protocols)
        delegate.opened = { [weak self] in
            MainActor.assumeIsolated {
                guard let self, !self.closed else { return }
                self.isOpen = true
                self.events.opened(self)
            }
        }
        task.resume()
        receive()
        ping()
    }

    private func finish(_ status: Int?) {
        guard !closed else { return }
        let closedEvent = events.closed
        close()
        closedEvent(self, status)
    }

    private func receive() {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, !self.closed else { return }
                switch result {
                case .success(.data(let data)): self.events.data(self, data)
                case .success(.string(let text)): self.events.text(self, text)
                case .success: break
                case .failure:
                    self.finish((self.task.response as? HTTPURLResponse)?.statusCode)
                    return
                }
                self.receive()
            }
        }
    }

    /// Keeps the connection up through proxies that drop quiet sockets.
    private func ping() {
        Task { [weak self] in
            while true {
                try? await Task.sleep(for: .seconds(30))
                guard let self, !self.closed else { return }
                self.task.sendPing { _ in }
            }
        }
    }

    func send(_ data: Data) { send(.data(data)) }

    /// A text frame, such as where this device's caret is.
    func send(_ text: String) { send(.string(text)) }

    private func send(_ message: URLSessionWebSocketTask.Message) {
        guard !closed else { return }
        task.send(message) { [weak self] error in
            guard error != nil else { return }
            Task { @MainActor in
                guard let self else { return }
                self.finish((self.task.response as? HTTPURLResponse)?.statusCode)
            }
        }
    }

    func close() {
        guard !closed else { return }
        closed = true
        isOpen = false
        events = Events()
        task.cancel(with: .normalClosure, reason: nil)
        session.invalidateAndCancel()
    }

    private final class Delegate: NSObject, URLSessionWebSocketDelegate {
        var opened: () -> Void = {}
        func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) { opened() }
    }
}
