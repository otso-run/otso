import Foundation
import Automerge
import OtsoKit

/// The drafts hub's HTTP API (packages/otso-drafts-hub). It signs in with the site's own token, the one the app
/// already publishes with, so there is no second sign-in to expire.
public struct DraftHub: Sendable {
    public struct Summary: Equatable, Sendable {
        public var id: UUID
        public var title: String
        public var modified: Int64
        public var deleted: Bool
        public var heads: Set<String>
        /// Another device posted the draft, so it stays deleted even when this device changed it since.
        public var posted: Bool = false
    }

    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    /// The hub's address, without its /v1/drafts path.
    public let base: String
    private let token: @Sendable () -> String?
    private let transport: Transport

    public init(url: String, token: @escaping @Sendable () -> String?, transport: @escaping Transport = { try await Network.send($0) }) {
        base = DraftHub.normalize(url)
        self.token = token
        self.transport = transport
    }

    /// The draft's live editing socket, for `LiveDraft`.
    public func socketURL(_ id: UUID) -> URL? { URL(string: socketBase + "/v1/drafts/\(id.uuidString)/sync") }
    /// Every device learns here when any draft changes.
    public func eventsURL() -> URL? { URL(string: socketBase + "/v1/drafts/events") }
    private var socketBase: String {
        if base.hasPrefix("https://") { return "wss://" + base.dropFirst(8) }
        if base.hasPrefix("http://") { return "ws://" + base.dropFirst(7) }
        return base
    }

    public var authorization: String? { token().map { "Bearer \($0)" } }

    /// A socket signs in with these subprotocols, as the hub accepts from clients that can't rely on headers: `otso-drafts`
    /// and the token in base64url. The hub answers with `otso-drafts`.
    public var socketProtocols: [String]? {
        guard let token = token() else { return nil }
        let encoded = Data(token.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return [DraftHub.subprotocol, DraftHub.bearerPrefix + encoded]
    }

    public static let subprotocol = "otso-drafts"
    static let bearerPrefix = "otso.bearer."

    public func list() async throws -> [Summary] {
        let (data, _) = try await send("GET", "/v1/drafts", accept: "application/json")
        let body = try JSONDecoder().decode(JSONValue.self, from: data)
        return (body.object?["drafts"]?.array ?? []).compactMap { item in
            guard let o = item.object, let raw = o["id"]?.string, let id = UUID(uuidString: raw) else { return nil }
            var modified: Int64 = 0
            if case .number(let n)? = o["modified"] { modified = Int64(n) }
            var deleted = false
            if case .bool(let b)? = o["deleted"] { deleted = b }
            var posted = false
            if case .number(let n)? = o["posted"] { posted = n > 0 }
            return Summary(id: id, title: o["title"]?.string ?? "", modified: modified, deleted: deleted,
                           heads: Set((o["heads"]?.array ?? []).compactMap(\.string)), posted: posted)
        }
    }

    /// The draft's whole Automerge document, or nil when the hub has never seen it.
    public func document(_ id: UUID) async throws -> Data? {
        let (data, response) = try await send("GET", "/v1/drafts/\(id.uuidString)", accept: "application/octet-stream", allow404: true)
        return response.statusCode == 404 ? nil : data
    }

    /// Sends this device's document and answers with the hub's, which has both sides' changes.
    public func merge(_ id: UUID, _ document: Data) async throws -> Data {
        try await send("POST", "/v1/drafts/\(id.uuidString)", body: document, accept: "application/octet-stream").0
    }

    /// Marks the draft deleted everywhere. `posted`: it was posted, so no device that hadn't heard can bring it back.
    public func delete(_ id: UUID, posted: Bool = false) async throws {
        _ = try await send("DELETE", "/v1/drafts/\(id.uuidString)" + (posted ? "?posted=1" : ""), allow404: true)
    }

    private func send(_ method: String, _ path: String, body: Data? = nil, accept: String = "*/*", allow404: Bool = false) async throws -> (Data, HTTPURLResponse) {
        guard let authorization, let url = URL(string: base + path) else { throw authorization == nil ? DraftHubSignIn() : OtsoError("The drafts hub address isn’t valid.") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 30
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        request.setValue(accept, forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await transport(request)
        switch response.statusCode {
        case 401, 403: throw DraftHubSignIn()
        case 404 where allow404: break
        case 200..<300: break
        default: throw OtsoError("The drafts hub answered \(response.statusCode).", status: response.statusCode)
        }
        return (data, response)
    }

    /// Accepts the hub's address with or without its /v1/drafts path.
    public static func normalize(_ url: String) -> String {
        var value = url.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix("/") { value.removeLast() }
        if !value.isEmpty && !value.contains("://") { value = "https://" + value }
        for suffix in ["/v1/drafts", "/v1"] where value.hasSuffix(suffix) { value.removeLast(suffix.count) }
        while value.hasSuffix("/") { value.removeLast() }
        return value
    }
}

/// The hub turned down this device's token. Signing in to the site again fixes it.
public struct DraftHubSignIn: LocalizedError, Equatable {
    public init() {}
    public var errorDescription: String? { "The drafts hub didn’t accept your sign-in. Sign in to your site again." }
}

/// Where this device keeps each draft's Automerge document, and what it last had in common with the hub.
public protocol DraftDocStore {
    func load(_ id: UUID) -> Data?
    func save(_ id: UUID, _ document: Data)
    /// The heads this device and the hub last both had, or nil when the hub has never seen this device's copy.
    func synced(_ id: UUID) -> Set<String>?
    func setSynced(_ id: UUID, _ heads: Set<String>)
    /// The document as it was when this device's copy of the draft last matched it. Edits made here are written
    /// against it, so a copy that is behind the document never undoes what other devices wrote.
    func base(_ id: UUID) -> Data?
    func setBase(_ id: UUID, _ document: Data)
    /// Drafts deleted here that the hub hasn't heard about yet.
    func pendingDeletes() -> Set<UUID>
    func setPendingDelete(_ id: UUID, _ pending: Bool)
    /// A draft posted here, which the hub hasn't heard about yet: a pending delete that keeps it deleted for good.
    func setPendingPost(_ id: UUID)
    /// Whether a pending delete is of a draft posted here.
    func pendingPosted(_ id: UUID) -> Bool
    func remove(_ id: UUID)
}

extension DraftDocStore {
    public func setPendingPost(_ id: UUID) { setPendingDelete(id, true) }
    public func pendingPosted(_ id: UUID) -> Bool { false }
}

/// A folder with `<id>.automerge`, `<id>.base` and `<id>.synced` for each draft, and `<id>.deleted` until the hub hears of it
/// (holding `posted` when the draft was posted).
public struct FileDraftDocStore: DraftDocStore, Sendable {
    public let folder: URL
    public init(folder: URL) { self.folder = folder }

    private func file(_ id: UUID, _ ext: String) -> URL { folder.appendingPathComponent("\(id.uuidString).\(ext)") }
    private func write(_ url: URL, _ data: Data) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try? data.write(to: url, options: [.atomic])
        #endif
    }
    private func read(_ url: URL) -> Data? { try? Data(contentsOf: url) }

    public func load(_ id: UUID) -> Data? { read(file(id, "automerge")) }
    public func save(_ id: UUID, _ document: Data) { write(file(id, "automerge"), document) }
    public func synced(_ id: UUID) -> Set<String>? {
        read(file(id, "synced")).map { Set(String(decoding: $0, as: UTF8.self).split(separator: ",").map(String.init)) }
    }
    public func setSynced(_ id: UUID, _ heads: Set<String>) { write(file(id, "synced"), Data(heads.sorted().joined(separator: ",").utf8)) }
    public func base(_ id: UUID) -> Data? { read(file(id, "base")) }
    public func setBase(_ id: UUID, _ document: Data) { write(file(id, "base"), document) }
    public func pendingDeletes() -> Set<UUID> {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return Set(names.filter { $0.hasSuffix(".deleted") }.compactMap { UUID(uuidString: String($0.dropLast(8))) })
    }
    public func setPendingDelete(_ id: UUID, _ pending: Bool) {
        if pending { write(file(id, "deleted"), Data()) } else { try? FileManager.default.removeItem(at: file(id, "deleted")) }
    }
    public func setPendingPost(_ id: UUID) { write(file(id, "deleted"), Data("posted".utf8)) }
    public func pendingPosted(_ id: UUID) -> Bool {
        read(file(id, "deleted")).map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) == "posted" } ?? false
    }
    public func remove(_ id: UUID) {
        for ext in ["automerge", "base", "synced"] { try? FileManager.default.removeItem(at: file(id, ext)) }
    }
}

/// Keeps this device's drafts and the hub's the same. Each draft is an Automerge document, so a change made on two
/// devices at once merges instead of leaving an "(other device)" copy, and a draft is never replaced by a stale one.
@MainActor
public final class DraftHubSync {
    /// What the app accepted: drafts saved as they now read, and drafts removed.
    public struct Changes: Equatable {
        public var saved: [Draft] = []
        public var removed: [UUID] = []
    }

    /// A change for the app to make, if this device's copy is still `previous` (nil: it has none).
    public enum Change {
        case save(Draft, previous: Draft?)
        case remove(UUID, previous: Draft)
        /// This device's copy of a draft the hub already has under another id: `previous` goes, `draft` takes its place.
        case replace(Draft, previous: Draft)
        /// The draft the change is about on this device.
        public var id: UUID {
            switch self {
            case .save(let draft, _): return draft.id
            case .remove(let id, _): return id
            case .replace(_, let previous): return previous.id
            }
        }
        public var previous: Draft? {
            switch self {
            case .save(_, let previous): return previous
            case .remove(_, let previous), .replace(_, let previous): return previous
            }
        }
    }

    public let hub: DraftHub
    private let store: DraftDocStore
    private var docs: [UUID: Document] = [:]
    /// Each draft as the last round left it here. A draft that is still the same, on a hub that still holds the same
    /// document, needs nothing from the next round: no files read or written, no document saved.
    private var settled: [UUID: Draft] = [:]
    /// The round running now; the next one waits for it.
    private var running: Task<Void, Never>?

    public init(hub: DraftHub, store: DraftDocStore) {
        self.hub = hub
        self.store = store
    }

    /// The draft's document, shared with a `LiveDraft` while the composer has it open.
    public func document(_ id: UUID) -> Document {
        if let doc = docs[id] { return doc }
        let doc = store.load(id).flatMap { try? Document($0) } ?? Document()
        docs[id] = doc
        return doc
    }

    /// The composer opens `draft` for live editing: edits made here since it last matched the document go in, and
    /// the draft comes back as the document now reads, when that differs.
    public func open(_ draft: Draft, now: Date = Date()) throws -> Draft? {
        let doc = document(draft.id)
        _ = try absorb(draft.id, doc, draft, now)
        guard let read = DraftDocs.read(doc, id: draft.id, local: draft), !same(read, draft) else { return nil }
        return read
    }

    /// Keeps what a live session did to the draft's document, when the composer saved the draft. `base` is the
    /// document holding exactly the draft as saved (`LiveDraft.snapshot`).
    public func keep(_ id: UUID, inSync: Bool, base: Data) {
        let doc = document(id)
        store.save(id, doc.save())
        store.setBase(id, base)
        if inSync { store.setSynced(id, DraftDocs.heads(doc)) }
    }

    /// The draft was deleted or posted here; the hub hears of it on the next `sync`. A posted draft stays deleted on the
    /// hub, so a device that opens it before it hears can't make it a draft again.
    public func deleted(_ id: UUID, posted: Bool = false) {
        if posted { store.setPendingPost(id) } else { store.setPendingDelete(id, true) }
    }

    /// One round with the hub. `drafts` are this device's drafts; `open` is the draft in the composer, which a
    /// `LiveDraft` keeps up to date instead. `apply` makes each change on the device as soon as it is known, and
    /// answers false when the draft changed there meanwhile; such a change waits, and the next round merges again.
    public func sync(_ drafts: [Draft], open: UUID? = nil, now: Date = Date(), apply: @escaping (Change) -> Bool = { _ in true }) async throws -> Changes {
        let previous = running
        let round = Task { @MainActor in
            await previous?.value
            return try await self.round(drafts, open: open, now: now, apply: apply)
        }
        running = Task { _ = try? await round.value }
        return try await round.value
    }

    private func round(_ drafts: [Draft], open: UUID?, now: Date, apply: (Change) -> Bool) async throws -> Changes {
        var changes = Changes()
        let pending = store.pendingDeletes()
        var local = Dictionary(drafts.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        for id in pending {
            if local[id] != nil { store.setPendingDelete(id, false); continue }
            // Still open, as when every word was cleared: the composer may fill it again, so it waits.
            if id == open { continue }
            try await hub.delete(id, posted: store.pendingPosted(id))
            store.setPendingDelete(id, false)
            forget(id)
        }
        let remote = Dictionary(try await hub.list().map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        /// Drafts this round already settled by matching copies.
        var handled = Set<UUID>()
        try await adoptCopies(&local, remote: remote, pending: pending, open: open, now: now, handled: &handled, changes: &changes, apply: apply)
        /// Each draft as this device now has it, for finding copies of one draft on the hub.
        var latest: [UUID: Draft] = [:]
        /// Copies another device removed whose photos' bytes are only here.
        var donors: [UUID: Draft] = [:]

        for (id, draft) in local.sorted(by: { $0.key.uuidString < $1.key.uuidString }) {
            if id == open || handled.contains(id) { continue }
            let doc = document(id)
            if let last = settled[id], same(last, draft), sameTime(last, draft), let there = remote[id], !there.deleted, there.heads == DraftDocs.heads(doc) {
                latest[id] = draft
                continue
            }
            settled[id] = nil
            let before = DraftDocs.heads(doc)
            let wrote = try absorb(id, doc, draft, now)
            let there = remote[id]
            let unpushed = wrote || store.synced(id) != before
            // Another device removed this copy, unchanged here, because it is one of several copies of one draft. A
            // photo or recording whose bytes are only here goes into the copy that stays before this one goes; its
            // words, which lost, are left as they are.
            if let there, there.deleted, !unpushed, draft.attachments.contains(where: { !$0.data.isEmpty && $0.remoteURL == nil }),
               remote.values.contains(where: { $0.id != id && !$0.deleted && DraftHubSync.short($0.id) == DraftHubSync.short(id) }) {
                donors[id] = draft
                continue
            }
            if let there, there.deleted, !unpushed {
                // Deleted on another device, and not changed here since: delete it here too.
                if apply(.remove(id, previous: draft)) { changes.removed.append(id); forget(id) }
                continue
            }
            if there == nil || there?.heads != DraftDocs.heads(doc) {
                try await merge(id, doc)
                if DraftDocs.isDeleted(doc) {
                    // A posted draft goes even when it changed here (opened before this device heard of the post): what
                    // was typed here went to the hub just now, and stays in the draft's history there.
                    if !unpushed || DraftDocs.isPosted(doc) {
                        keepDocument(id, doc)
                        if apply(.remove(id, previous: draft)) { changes.removed.append(id); forget(id) }
                        continue
                    }
                    // Changed here after another device deleted it: keep it, everywhere.
                    try DraftDocs.revive(doc, now: now)
                    try await merge(id, doc)
                }
            }
            keepDocument(id, doc)
            guard let next = dated(doc, id, local: draft) else { continue }
            // The list shows when a draft was last edited on any device, so a new time alone is saved too.
            let settles = same(next, draft) && sameTime(next, draft)
            if settles || apply(.save(next, previous: draft)) {
                if !same(next, draft) { changes.saved.append(next) }
                store.setBase(id, doc.save())
                // What the device holds now: the draft as saved, when nothing needed saving.
                latest[id] = settles ? draft : next
                settled[id] = next
            } else {
                latest[id] = draft
            }
        }

        try await mergeCopies(latest, donors: donors, remote: remote, open: open, now: now, changes: &changes, apply: apply)

        for (id, there) in remote.sorted(by: { $0.key.uuidString < $1.key.uuidString }) {
            if local[id] != nil || handled.contains(id) || id == open || pending.contains(id) || there.deleted { continue }
            guard let bytes = try await hub.document(id), let fetched = try? Document(bytes), !DraftDocs.isDeleted(fetched) else { continue }
            // A composer opened since the round began may already share this draft's document, so the hub's copy
            // goes into it rather than replacing it.
            let doc = document(id)
            try doc.merge(other: fetched)
            guard !DraftDocs.isDeleted(doc), let draft = dated(doc, id) else { continue }
            keepDocument(id, doc)
            if apply(.save(draft, previous: nil)) { changes.saved.append(draft); store.setBase(id, doc.save()) }
        }
        return changes
    }

    /// The 8 characters of an id that name a draft's file in the folder (`<title>-<8>.md`). A draft imported from the
    /// folder gets an id that starts with them, so every device's copy of one file shares them.
    static func short(_ id: UUID) -> String { String(id.uuidString.prefix(8)) }

    /// Before this device sends a draft the hub has never seen, it looks for the same draft already there: a copy that
    /// another device imported from the same file in a GitHub folder, so its id shares the first 8 characters. Such a
    /// draft takes the hub's id instead of becoming a second draft. When the two differ, the hub's version stays and
    /// this device's is written into the draft's history first, so neither is lost.
    private func adoptCopies(_ local: inout [UUID: Draft], remote: [UUID: DraftHub.Summary], pending: Set<UUID>, open: UUID?, now: Date,
                             handled: inout Set<UUID>, changes: inout Changes, apply: (Change) -> Bool) async throws {
        let unclaimed = remote.values.filter { !$0.deleted && local[$0.id] == nil && !pending.contains($0.id) && $0.id != open }
        var candidates = Dictionary(grouping: unclaimed, by: { DraftHubSync.short($0.id) })
        for (id, draft) in local.sorted(by: { $0.key.uuidString < $1.key.uuidString }) {
            // This device's version may already be on the hub as a deleted draft of its own, kept as history by an
            // adoption that stopped before it took the hub's id here.
            let kept = remote[id].map(\.deleted) == true
            guard id != open, remote[id] == nil || kept, store.synced(id) == nil, var options = candidates[DraftHubSync.short(id)], !options.isEmpty else { continue }
            // Two copies with the same short id: the one with the same title first.
            options.sort { ($0.title == draft.title ? 0 : 1, $0.id.uuidString) < ($1.title == draft.title ? 0 : 1, $1.id.uuidString) }
            let target = options.removeFirst()
            candidates[DraftHubSync.short(id)] = options
            guard let bytes = try await hub.document(target.id), let fetched = try? Document(bytes) else { continue }
            let doc = document(target.id)
            try doc.merge(other: fetched)
            guard !DraftDocs.isDeleted(doc) else { continue }
            var mine = draft
            mine.id = target.id
            guard var theirs = DraftDocs.read(doc, id: target.id, local: mine) else { continue }
            if DraftDocs.fingerprint(mine) != DraftDocs.fingerprint(theirs) {
                // This device's version goes to the hub as its own deleted draft under this device's id, so it
                // stays in the hub's history. The hub's draft is taken as it is: two devices adopting
                // it at once must not each write their version and then the hub's back into it, because those
                // writes are splices that merge into doubled text.
                // It goes up already deleted, so it is never a live copy, even if this round stops right after. When
                // an earlier round already sent it, the draft may have been edited here since: the history then gets
                // this version too.
                var own = Document()
                if kept, let bytes = try await hub.document(id), let fetched = try? Document(bytes) { own = fetched }
                let sent = kept ? DraftDocs.read(own, id: id, local: draft) : nil
                if sent.map({ DraftDocs.fingerprint($0) != DraftDocs.fingerprint(draft) }) ?? true {
                    try DraftDocs.write(own, draft, now: now)
                    try DraftDocs.delete(own, now: now)
                    _ = try await hub.merge(id, own.save())
                }
                // A photo or recording only this device has, not uploaded anywhere, stays with the draft: its bytes
                // are only in this device's copy, which the hub's id replaces. Adding it is not an edit to the
                // words, so the hub's draft keeps the time it last changed: stamped now, an older copy would look
                // newest when copies of one draft become one.
                let have = Set(DraftDocs.files(theirs))
                let only = zip(DraftDocs.files(mine), mine.attachments)
                    .filter { !have.contains($0.0) && !$0.1.data.isEmpty && $0.1.remoteURL == nil }.map(\.1)
                if !only.isEmpty {
                    theirs.attachments += only
                    let changed = DraftDocs.modified(doc)
                    try DraftDocs.write(doc, theirs, now: changed > 0 ? Date(timeIntervalSince1970: Double(changed) / 1000) : now)
                    try await merge(target.id, doc)
                }
            }
            keepDocument(target.id, doc)
            guard let adopted = DraftDocs.read(doc, id: target.id, local: mine) else { continue }
            // Either way neither id is sent or imported again this round; a refused change is tried on the next.
            handled.insert(id)
            handled.insert(target.id)
            if apply(.replace(adopted, previous: draft)) {
                changes.saved.append(adopted)
                changes.removed.append(id)
                store.setBase(target.id, doc.save())
                forget(id)
                local[id] = nil
                local[target.id] = adopted
            }
        }
    }

    /// Copies of one draft that already reached the hub under different ids, as when devices that had imported the same
    /// file from a GitHub folder each sent their copy, become one. The copy created first stays; when another copy was
    /// changed more recently, its version is written into the one that stays. The others are deleted, which keeps their
    /// history on the hub. Every device picks the same copy to keep.
    private func mergeCopies(_ latest: [UUID: Draft], donors: [UUID: Draft], remote: [UUID: DraftHub.Summary], open: UUID?, now: Date,
                             changes: inout Changes, apply: (Change) -> Bool) async throws {
        let ids = latest.keys.filter { remote[$0] != nil && $0 != open && !DraftDocs.isDeleted(document($0)) }
        let given = Dictionary(grouping: donors.values, by: { DraftHubSync.short($0.id) })
        for (short, group) in Dictionary(grouping: ids, by: DraftHubSync.short) where group.count > 1 || given[short] != nil {
            let gifts = given[short] ?? []
            guard let keeper = group.min(by: { (DraftDocs.created(document($0)), $0.uuidString) < (DraftDocs.created(document($1)), $1.uuidString) }),
                  let shown = latest[keeper] else { continue }
            let keeperDoc = document(keeper)
            // Another device may be making these copies one right now: what it already wrote into the copy that stays
            // comes in first, so the newest version isn't written in twice (Automerge would keep both insertions).
            if let bytes = try await hub.document(keeper), let fetched = try? Document(bytes) {
                let before = DraftDocs.heads(keeperDoc)
                try keeperDoc.merge(other: fetched)
                if DraftDocs.heads(keeperDoc) != before { keepDocument(keeper, keeperDoc) }
            }
            guard !DraftDocs.isDeleted(keeperDoc), var kept = DraftDocs.read(keeperDoc, id: keeper, local: shown) else { continue }
            let others = group.filter { $0 != keeper }.sorted(by: { $0.uuidString < $1.uuidString })
            // The newest copy, judged by each copy's own last change before anything is rewritten. It only needs
            // writing when it says something different from the one that stays.
            let keptChanged = DraftDocs.modified(keeperDoc)
            let newest = others.compactMap { other -> (copy: Draft, changed: Int64)? in
                guard var copy = latest[other], copy.kind == kept.kind else { return nil }
                copy.id = keeper
                copy.original = kept.original
                let changed = DraftDocs.modified(document(other))
                return changed > keptChanged ? (copy, changed) : nil
            }.max(by: { $0.changed < $1.changed })
            var local = kept
            var write = false
            // The copy that stays keeps the chosen version's own change time, so a later edit to another copy still
            // counts as newer on the next round.
            var stamp = Date(timeIntervalSince1970: Double(keptChanged) / 1000)
            if let newer = newest, DraftDocs.fingerprint(newer.copy) != DraftDocs.fingerprint(kept) {
                local = newer.copy
                write = true
                stamp = Date(timeIntervalSince1970: Double(newer.changed) / 1000)
            }
            // Photos and recordings live only in each copy's file here, and the copies go below: each file of the one
            // that stays takes the bytes any copy has for it, even when the copies' words already match. One that no
            // other device has (no upload address) and the version that stays lacks is added to it, so it isn't lost.
            for source in [kept] + others.compactMap({ latest[$0] }) + gifts {
                var mine = source
                mine.id = keeper
                for (file, attachment) in zip(DraftDocs.files(mine), mine.attachments) where !attachment.data.isEmpty {
                    if let at = DraftDocs.files(local).firstIndex(of: file) {
                        if local.attachments[at].data.isEmpty { local.attachments[at].data = attachment.data }
                    } else if attachment.remoteURL == nil {
                        local.attachments.append(attachment)
                        write = true
                    }
                }
            }
            var wrote = false
            if write {
                try DraftDocs.write(keeperDoc, local, now: stamp)
                try await merge(keeper, keeperDoc)
                keepDocument(keeper, keeperDoc)
                wrote = true
            }
            guard let next = DraftDocs.read(keeperDoc, id: keeper, local: local) else { continue }
            if wrote || !same(next, shown) {
                // The copies only go once the one that stays holds the newest version and every photo's bytes.
                guard apply(.save(next, previous: shown)) else { continue }
                changes.saved.append(next)
                store.setBase(keeper, keeperDoc.save())
                settled[keeper] = nil
                kept = next
            }
            for other in others {
                guard let copy = latest[other], copy.kind == kept.kind else { continue }
                // A copy edited on another device since this round read it waits for the next round, which takes
                // that edit into account.
                if let bytes = try await hub.document(other), let fresh = try? Document(bytes),
                   DraftDocs.heads(fresh) != DraftDocs.heads(document(other)) { continue }
                guard apply(.remove(other, previous: copy)) else { continue }
                changes.removed.append(other)
                store.setPendingDelete(other, true)
                try await hub.delete(other)
                store.setPendingDelete(other, false)
                forget(other)
            }
            // Already removed on the hub; their photos are in the copy that stays now.
            for gift in gifts where apply(.remove(gift.id, previous: gift)) {
                changes.removed.append(gift.id)
                forget(gift.id)
            }
        }
    }

    /// Writes this device's copy into the document as edits against `DraftDocStore.base`. Returns true if it changed anything.
    private func absorb(_ id: UUID, _ doc: Document, _ draft: Draft, _ now: Date) throws -> Bool {
        guard let saved = store.base(id), let base = try? Document(saved) else {
            // The first time, the copy here is all there is to go by; from now on it matches the document.
            // A draft new to the hub keeps the time it last changed here: sending it isn't an edit.
            let stamp = DraftDocs.isEmpty(doc) && draft.modified > Date(timeIntervalSince1970: 0) ? min(draft.modified, now) : now
            let wrote = try DraftDocs.write(doc, draft, now: stamp)
            let bytes = doc.save()
            store.save(id, bytes)
            store.setBase(id, bytes)
            return wrote
        }
        // An edit made here counts from when it was made, not from when it is sent.
        let stamp = DraftDocs.millis(draft.modified) > DraftDocs.modified(base) ? min(draft.modified, now) : now
        guard try DraftDocs.write(base, draft, now: stamp) else { return false }
        // The document is saved first, so the base never holds edits the saved document lacks.
        try doc.merge(other: base)
        store.save(id, doc.save())
        // The copy here now matches the base with its edits, which the document holds.
        store.setBase(id, base.save())
        return true
    }

    private func keepDocument(_ id: UUID, _ doc: Document) {
        store.save(id, doc.save())
        store.setSynced(id, DraftDocs.heads(doc))
    }

    private func forget(_ id: UUID) {
        store.remove(id)
        docs[id] = nil
        settled[id] = nil
    }

    private func merge(_ id: UUID, _ doc: Document) async throws {
        let merged = try Document(try await hub.merge(id, doc.save()))
        try doc.merge(other: merged)
    }

    /// True when both hold the same draft, ignoring when each was last saved.
    private func same(_ a: Draft, _ b: Draft) -> Bool {
        var a = a, b = b
        a.modified = .distantPast; b.modified = .distantPast
        return a == b
    }

    /// True when both were last edited at the same time, to the millisecond a document keeps.
    private func sameTime(_ a: Draft, _ b: Draft) -> Bool { DraftDocs.millis(a.modified) == DraftDocs.millis(b.modified) }

    /// The draft `doc` holds, with when someone last edited it.
    private func dated(_ doc: Document, _ id: UUID, local: Draft? = nil) -> Draft? {
        guard var draft = DraftDocs.read(doc, id: id, local: local) else { return nil }
        let edited = DraftDocs.edited(doc)
        if edited > 0 { draft.modified = Date(timeIntervalSince1970: Double(edited) / 1000) }
        return draft
    }
}

/// Live editing of one draft: Automerge sync messages over the hub's WebSocket for the draft. Every device in the
/// draft sees each change as it is typed, and simultaneous typing merges.
///
/// The app owns the socket: it passes binary frames to `receive`, sends what `send` is given, and calls `connected`
/// each time the socket opens.
@MainActor
public final class LiveDraft {
    private let id: UUID
    private let doc: Document
    private let send: (Data) -> Void
    private var state = SyncState()
    /// The document as the composer last showed it. Typing is written as edits against it, so a change that reached
    /// the document some other way (a background round, say) is never undone by the composer's older copy.
    private let seen: Document

    public init(id: UUID, doc: Document, send: @escaping (Data) -> Void) {
        self.id = id
        self.doc = doc
        self.send = send
        seen = doc.fork()
    }

    /// A new socket: the hub remembers nothing of this device's last one, so the exchange starts over.
    public func connected() {
        state = SyncState()
        flush()
    }

    /// A change typed here, as the whole draft the composer shows. Returns the draft as it now reads when the
    /// document also holds changes the composer hasn't shown yet, else nil.
    public func edit(_ draft: Draft, now: Date = Date()) throws -> Draft? {
        if try DraftDocs.write(seen, draft, now: now) {
            try doc.merge(other: seen)
            flush()
        }
        return try catchUp(draft)
    }

    /// A frame from the hub. Returns the draft as it now reads when someone else's change arrived, else nil.
    public func receive(_ message: Data, local: Draft?) throws -> Draft? {
        try doc.receiveSyncMessage(state: state, message: message)
        flush()
        return try catchUp(local)
    }

    /// Writes `draft`, as the composer saved it, and answers with the document holding exactly that draft: the base
    /// for `DraftHubSync.keep`. Changes the composer hasn't shown yet aren't in it, so they still reach the saved draft.
    public func snapshot(_ draft: Draft, now: Date = Date()) throws -> Data {
        if try DraftDocs.write(seen, draft, now: now) {
            try doc.merge(other: seen)
            flush()
        }
        return seen.save()
    }

    /// True when the hub has everything this device has, as far as its last message said.
    public var inSync: Bool { state.theirHeads == doc.heads() }

    // MARK: Cursors

    /// The presence frame for this device's caret, `caret` UTF-16 units into `shown`, the body as the composer shows
    /// it. Write the composer's typing first (`edit`), so the cursor points at a character the other devices will get.
    public func presence(caret: Int, in shown: String, name: String) -> String {
        let at = DraftDocs.cursor(seen, offset: TextDiff.moveCaret(shown, DraftDocs.bodyText(seen), caret))
        return Presence.message(name: name, cursor: at.cursor, index: at.index)
    }

    /// Where another device's caret is in `shown`, the body as the composer shows it, in UTF-16 units; nil when it
    /// can't be placed.
    public func place(_ presence: Presence, in shown: String) -> Int? {
        guard let offset = DraftDocs.offset(seen, cursor: presence.cursor, index: presence.index) else { return nil }
        return TextDiff.moveCaret(DraftDocs.bodyText(seen), shown, offset)
    }

    private func catchUp(_ local: Draft?) throws -> Draft? {
        guard DraftDocs.heads(doc) != DraftDocs.heads(seen) else { return nil }
        try seen.merge(other: doc)
        return DraftDocs.read(doc, id: id, local: local)
    }

    private func flush() {
        while let message = doc.generateSyncMessage(state: state) { send(message) }
    }
}
