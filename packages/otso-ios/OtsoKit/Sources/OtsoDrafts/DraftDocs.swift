import Foundation
import Automerge
import OtsoKit

/// A draft as an Automerge document, the form the drafts hub keeps and syncs (packages/otso-drafts-hub).
///
/// The document holds `id`, `type`, `title` and `body` (both collaborative text, so two devices typing into the same
/// draft merge character by character), `meta` (every other front matter key, written as the Markdown file writes
/// them: `tags`, `syndicate-to`, `fields`, `legs`, `attachments`, `social-copy` and so on), `created`, `modified` and
/// `deleted`, and once the draft was moved in the person's own order, `position` (`DraftOrder`). The edit baseline (`Draft.original`) and attachment bytes stay on the device.
///
/// The same layout as the Android app's `DraftDocs.kt` and the reMarkable's `draftdoc.cpp`.
public enum DraftDocs {
    static let root = ObjId.ROOT

    /// The front matter keys a draft writes, other than type and title, as `DraftExport.markdown` writes them.
    public static func meta(_ draft: Draft) -> [String: JSONValue] {
        var meta: [String: JSONValue] = [:]
        func add(_ key: String, _ value: String) {
            if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { meta[key] = .string(value) }
        }
        add("target", draft.target)
        let tags = draft.tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !tags.isEmpty { meta["tags"] = .array(tags.map(JSONValue.string)) }
        add("slug", draft.slug)
        add("published", draft.published)
        add("visibility", draft.visibility)
        add("channel", draft.channel)
        add("location", draft.location)
        if !draft.syndication.isEmpty { meta["syndicate-to"] = .array(draft.syndication.map(JSONValue.string)) }
        if draft.remoteDraft { meta["post-status"] = .string("draft") }
        if draft.isHTML { meta["html"] = .bool(true) }
        let fields = draft.fields.filter { !$0.value.isEmpty }
        if !fields.isEmpty { meta["fields"] = .object(fields.mapValues(JSONValue.string)) }
        if !draft.legs.isEmpty {
            meta["legs"] = .array(draft.legs.map { leg in
                let values = [("transit-type", leg.transitType), ("operator", leg.operatorName), ("number", leg.number), ("origin", leg.origin),
                              ("destination", leg.destination), ("departure", leg.departure), ("arrival", leg.arrival)].filter { !$0.1.isEmpty }
                return .object(Dictionary(uniqueKeysWithValues: values.map { ($0.0, JSONValue.string($0.1)) }))
            })
        }
        if !draft.attachments.isEmpty {
            meta["attachments"] = .array(zip(draft.attachments, files(draft)).map { attachment, file in
                var o: [String: JSONValue] = ["file": .string(file), "type": .string(attachment.mimeType)]
                if !attachment.alt.isEmpty { o["alt"] = .string(attachment.alt) }
                if let url = attachment.remoteURL { o["url"] = .string(url.absoluteString) }
                return .object(o)
            })
        }
        // Custom text for Bluesky and Mastodon. Always written, as {} when there is none, so clearing it reaches the
        // other devices; only a client that doesn't know it leaves the key out.
        meta["social-copy"] = .object(socialJSON(draft.socialCopy))
        if let url = draft.editURL { add("edits", url.absoluteString) }
        if let site = draft.accountURL { add("site", site.absoluteString) }
        return meta
    }

    private static func socialJSON(_ copy: SocialCopy?) -> [String: JSONValue] {
        guard let copy else { return [:] }
        return [
            "shared": .array(copy.shared.map(JSONValue.string)),
            "targets": .object(copy.targets.mapValues { .array($0.map(JSONValue.string)) }),
            "separate": .bool(copy.separate),
            "link-back": .bool(copy.linkBack),
        ]
    }

    /// Each attachment's file in the folder, which also names it in the document.
    static func files(_ draft: Draft) -> [String] { DraftExport.paths(draft, folder: "").attachments }

    /// Changes `doc` to hold `draft`, with the smallest edits: text changes become splices, and a meta key is only
    /// written when its value differs. Returns true when anything changed.
    ///
    /// A deleted draft only comes back when `draft` changes something: an open composer saving the very contents
    /// another device deleted must not undo that deletion. A posted draft never comes back.
    ///
    /// Bringing a document another app wrote into the form this one writes (an empty `fields` left out, say) isn't an
    /// edit either: when the draft last changed stays as it was.
    @discardableResult
    public static func write(_ doc: Document, _ draft: Draft, now: Date = Date()) throws -> Bool {
        let fresh = isEmpty(doc)
        let edited = fresh || read(doc, id: draft.id).map(fingerprint) != fingerprint(draft)
        var changed = false
        func setString(_ key: String, _ value: String) throws {
            if string(try doc.get(obj: root, key: key)) != value { try doc.put(obj: root, key: key, value: .String(value)); changed = true }
        }
        try setString("id", draft.id.uuidString)
        try setString("type", draft.kind.rawValue)
        if try text(doc, "title", draft.title, fresh: fresh) { changed = true }
        if try text(doc, "body", draft.content, fresh: fresh) { changed = true }

        let wanted = meta(draft)
        let metaId: ObjId
        var current: [String: JSONValue] = [:]
        if case .Object(let id, .Map)? = try doc.get(obj: root, key: "meta") {
            metaId = id
            current = (try json(doc, .Object(id, .Map))).object ?? [:]
        } else {
            metaId = try doc.putObject(obj: root, key: "meta", ty: .Map); changed = true
        }
        if try update(doc, metaId, current, wanted) { changed = true }

        if edited, changed, isDeleted(doc), !isPosted(doc) { try doc.put(obj: root, key: "deleted", value: .Boolean(false)) }
        if try doc.get(obj: root, key: "created") == nil { try doc.put(obj: root, key: "created", value: .Int(millis(now))); changed = true }
        if edited, changed {
            try doc.put(obj: root, key: "modified", value: .Int(millis(now)))
        }
        // Moving a draft isn't an edit, so when it last changed stays as it was.
        if let wanted = draft.position, wanted != position(doc) { try doc.put(obj: root, key: "position", value: .F64(wanted)); changed = true }
        if changed { doc.commitWith(timestamp: now) }
        return changed
    }

    /// Where the draft goes in the person's own order: its own position once it was moved, and until then when it was made.
    public static func position(_ doc: Document) -> Double? {
        decimal(get(doc, "position")) ?? decimal(get(doc, "created")).flatMap { $0 > 0 ? $0 : nil }
    }

    /// Brings a deleted draft back exactly as the document holds it, other devices' last edits included. Not a posted one.
    public static func revive(_ doc: Document, now: Date = Date()) throws {
        guard isDeleted(doc), !isPosted(doc) else { return }
        try doc.put(obj: root, key: "deleted", value: .Boolean(false))
        try doc.put(obj: root, key: "modified", value: .Int(millis(now)))
        doc.commitWith(timestamp: now)
    }

    /// Marks the draft deleted, as the hub does for DELETE. Its history stays.
    public static func delete(_ doc: Document, now: Date = Date()) throws {
        try doc.put(obj: root, key: "deleted", value: .Boolean(true))
        try doc.put(obj: root, key: "modified", value: .Int(millis(now)))
        doc.commitWith(timestamp: now)
    }

    /// Marks the draft posted and deleted, as the hub does for `DELETE ?posted`. Unlike a plain delete, an edit made
    /// afterwards on a device that hadn't heard can't bring it back.
    public static func post(_ doc: Document, now: Date = Date()) throws {
        try doc.put(obj: root, key: "deleted", value: .Boolean(true))
        try doc.put(obj: root, key: "posted", value: .Int(millis(now)))
        try doc.put(obj: root, key: "modified", value: .Int(millis(now)))
        doc.commitWith(timestamp: now)
    }

    /// Whether a device posted the draft. It stays deleted: no device brings it back.
    public static func isPosted(_ doc: Document) -> Bool { (number(get(doc, "posted")) ?? 0) > 0 }

    public static func isEmpty(_ doc: Document) -> Bool { doc.heads().isEmpty }

    public static func isDeleted(_ doc: Document) -> Bool { isDeleted(doc, at: nil) }

    private static func isDeleted(_ doc: Document, at heads: Set<ChangeHash>?) -> Bool {
        if case .Scalar(.Boolean(true))? = get(doc, "deleted", at: heads) { return true }
        return false
    }

    /// When the draft was last written to, in milliseconds since 1970, or 0. Of changes made apart on two devices, the later one.
    public static func modified(_ doc: Document) -> Int64 { modified(doc, at: nil) }

    private static func modified(_ doc: Document, at heads: Set<ChangeHash>?) -> Int64 {
        let values: Set<Value>?
        if let heads { values = try? doc.getAllAt(obj: root, key: "modified", heads: heads) } else { values = try? doc.getAll(obj: root, key: "modified") }
        return (values ?? []).compactMap { number($0) }.max() ?? 0
    }

    /// When someone last edited the draft on any device. Usually `modified`, but an app that rewrites a draft in its own
    /// form as it syncs can put the time of that sync there. So changes at the end of the history that left the draft
    /// reading as it did before them are passed over. As the Android app's `DraftDocs.edited`.
    ///
    /// Automerge can fail inside while it goes through a document's history. That document can't be used again: even
    /// saving it stops the app. So this reads a copy, and only with calls that throw when that happens, unlike
    /// `change(hash:)`. The date is then the one the draft was last written with.
    public static func edited(_ doc: Document) -> Int64 {
        do {
            let copy = try Document(doc.save())
            var heads = copy.heads()
            let history = try DraftHistory.parents(copy.encodeChangesSince(heads: []))
            func contents(_ heads: Set<ChangeHash>) -> (words: Data?, deleted: Bool) {
                (read(copy, id: UUID(), local: nil, at: heads).map(fingerprint), isDeleted(copy, at: heads))
            }
            /// The change's parents, when it left the draft reading as they did.
            func passedOver(_ head: ChangeHash) -> Set<ChangeHash>? {
                guard let parents = history[head], !parents.isEmpty else { return nil }
                // Against its own parents, not the draft as merged: an edit that lost to one made at the same time is still an edit.
                return contents([head]) == contents(parents) ? parents : nil
            }
            /// Changes already found to be edits, which end the walk on their branch.
            var edits = Set<ChangeHash>()
            var steps = 0
            while steps < 50, let head = heads.first(where: { !edits.contains($0) }) {
                steps += 1
                if let parents = passedOver(head) {
                    heads.remove(head)
                    heads.formUnion(parents)
                } else {
                    edits.insert(head)
                }
            }
            let last = heads.map { modified(copy, at: [$0]) }.max() ?? 0
            return last > 0 ? last : modified(doc)
        } catch {
            return modified(doc)
        }
    }

    /// When the draft was first written to its document, in milliseconds since 1970, or 0.
    public static func created(_ doc: Document) -> Int64 { number(get(doc, "created")) ?? 0 }

    /// What a draft holds, apart from its id and when it was saved: two copies with the same fingerprint are the same draft.
    public static func fingerprint(_ draft: Draft) -> Data {
        var d = draft
        d.id = UUID(uuidString: "00000000-0000-4000-8000-000000000000")!
        let value = JSONValue.object(["type": .string(d.kind.rawValue), "title": .string(d.title), "body": .string(d.content), "meta": .object(meta(d))])
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(value)) ?? Data()
    }

    /// A key of the document's root, now or as it was at `heads`, or nil when it is missing or can't be read.
    private static func get(_ doc: Document, _ key: String, at heads: Set<ChangeHash>? = nil) -> Value? {
        if let heads { return try? doc.getAt(obj: root, key: key, heads: heads) }
        return try? doc.get(obj: root, key: key)
    }

    /// The draft `doc` holds, or nil when it is empty. `local` is the same draft as this device has it: its edit
    /// baseline, the bytes of attachments it already has, and its social text when the document has none, are kept.
    public static func read(_ doc: Document, id: UUID, local: Draft? = nil) -> Draft? {
        isEmpty(doc) ? nil : read(doc, id: id, local: local, at: nil)
    }

    /// The draft as `doc` holds it now, or as it held it at `heads`.
    private static func read(_ doc: Document, id: UUID, local: Draft?, at heads: Set<ChangeHash>?) -> Draft? {
        let meta = (get(doc, "meta", at: heads).flatMap { try? json(doc, $0, at: heads) })?.object ?? [:]
        func value(_ key: String) -> String { text(meta[key]) ?? "" }

        let kind = PostKind(rawValue: string(get(doc, "type", at: heads)) ?? "") ?? .note
        let docID = string(get(doc, "id", at: heads)).flatMap { UUID(uuidString: $0) } ?? id
        var draft = Draft(kind: kind)
        draft.id = docID
        draft.title = textOf(doc, "title", at: heads)
        draft.content = textOf(doc, "body", at: heads)
        if case .bool(let html)? = meta["html"] { draft.isHTML = html } else { draft.isHTML = value("html") == "true" }
        draft.target = value("target")
        draft.tags = list(meta["tags"]).joined(separator: ", ")
        draft.slug = value("slug")
        draft.visibility = value("visibility")
        draft.channel = value("channel")
        draft.syndication = list(meta["syndicate-to"])
        draft.location = value("location")
        draft.published = value("published")
        draft.remoteDraft = value("post-status") == "draft"
        draft.fields = (meta["fields"]?.object ?? [:]).compactMapValues { text($0) }

        let legs: [Leg] = (meta["legs"]?.array ?? []).compactMap { entry in
            guard let o = entry.object else { return nil }
            func v(_ key: String) -> String { text(o[key]) ?? "" }
            var leg = Leg(origin: v("origin"), destination: v("destination"), departure: v("departure"), arrival: v("arrival"))
            leg.transitType = v("transit-type").isEmpty ? "air" : v("transit-type")
            leg.operatorName = v("operator"); leg.number = v("number")
            return leg
        }
        // Legs carry a local id; keep it when nothing else changed so the composer's list doesn't redraw.
        if let kept = local?.legs, kept.count == legs.count, zip(kept, legs).allSatisfy({ a, b in var b = b; b.id = a.id; return a == b }) {
            draft.legs = kept
        } else {
            draft.legs = legs
        }

        let localFiles: [String: Attachment] = local.map { Dictionary(zip(files($0), $0.attachments), uniquingKeysWith: { a, _ in a }) } ?? [:]
        draft.attachments = (meta["attachments"]?.array ?? []).compactMap { entry in
            guard let o = entry.object, let file = text(o["file"]), !file.isEmpty else { return nil }
            let url = text(o["url"]).flatMap { $0.isEmpty ? nil : URL(string: $0) }
            let alt = text(o["alt"]) ?? ""
            if var mine = localFiles[file] {
                mine.alt = alt
                mine.remoteURL = url ?? mine.remoteURL
                return mine
            }
            // Another device's attachment: its bytes stay there until it is uploaded, so only its address travels.
            let type = text(o["type"]) ?? ""
            var attachment = Attachment(data: Data(), filename: String(file.split(separator: "/").last ?? Substring(file)),
                                        mimeType: type.isEmpty ? "application/octet-stream" : type, alt: alt)
            attachment.id = attachmentID(file)
            attachment.remoteURL = url
            return attachment
        }

        // A device that doesn't know custom social text leaves the key out: this device's own copy is kept then.
        if let copy = meta["social-copy"]?.object {
            draft.socialCopy = socialCopy(from: copy)
        } else {
            draft.socialCopy = local?.socialCopy
        }
        draft.editURL = value("edits").isEmpty ? nil : URL(string: value("edits"))
        draft.original = local?.original
        draft.accountURL = value("site").isEmpty ? nil : URL(string: value("site"))
        let changed = modified(doc, at: heads)
        draft.modified = changed > 0 ? Date(timeIntervalSince1970: Double(changed) / 1000) : (local?.modified ?? Date())
        draft.position = position(doc) ?? local?.position
        return draft
    }

    private static func socialCopy(from o: [String: JSONValue]) -> SocialCopy? {
        guard !o.isEmpty else { return nil }
        var copy = SocialCopy()
        copy.shared = (o["shared"]?.array ?? []).compactMap { text($0) }
        copy.targets = (o["targets"]?.object ?? [:]).mapValues { ($0.array ?? []).compactMap { text($0) } }
        if case .bool(let separate)? = o["separate"] { copy.separate = separate }
        if case .bool(let linkBack)? = o["link-back"] { copy.linkBack = linkBack }
        return copy
    }

    /// An attachment named media/<draft>-<attachment>.<ext> keeps the attachment's id prefix, so its file name stays put.
    static func attachmentID(_ file: String) -> UUID {
        let random = UUID().uuidString
        let name = (String(file.split(separator: "/").last ?? "") as NSString).deletingPathExtension
        let short = name.split(separator: "-").last.map(String.init) ?? ""
        guard short.count == 8, short.allSatisfy(\.isHexDigit) else { return UUID() }
        return UUID(uuidString: short.uppercased() + random.dropFirst(8)) ?? UUID()
    }

    /// The document's heads as hex, as the hub lists them.
    public static func heads(_ doc: Document) -> Set<String> { Set(doc.heads().map(\.debugDescription)) }

    // MARK: Text

    private static func textOf(_ doc: Document, _ key: String, at heads: Set<ChangeHash>?) -> String {
        switch get(doc, key, at: heads) {
        case .Object(let id, .Text)?: return (try? textValue(doc, id, at: heads)) ?? ""
        case .Scalar(.String(let value))?: return value
        default: return ""
        }
    }

    private static func textValue(_ doc: Document, _ id: ObjId, at heads: Set<ChangeHash>?) throws -> String {
        if let heads { return try doc.textAt(obj: id, heads: heads) }
        return try doc.text(obj: id)
    }

    /// Makes the text at `key` read `wanted`, splicing only the part that differs. Text another app left out stays out
    /// while it is empty, unless the document is `fresh`.
    private static func text(_ doc: Document, _ key: String, _ wanted: String, fresh: Bool) throws -> Bool {
        let existing = try doc.get(obj: root, key: key)
        if existing == nil, wanted.isEmpty, !fresh { return false }
        guard case .Object(let id, .Text)? = existing else {
            let created = try doc.putObject(obj: root, key: key, ty: .Text)
            if !wanted.isEmpty { try doc.updateText(obj: created, value: wanted) }
            return true
        }
        guard try doc.text(obj: id) != wanted else { return false }
        // Automerge works out the smallest edit, by whole characters, so an emoji is never split.
        try doc.updateText(obj: id, value: wanted)
        return true
    }

    // MARK: Meta values

    /// Makes the map `obj` (now `current`) hold `wanted`, writing only what differs. A nested map is updated key by
    /// key and a list of pictures entry by entry rather than replaced, so two devices changing different `fields`,
    /// or different pictures, at the same time both keep their change. As the Android app's `DraftDocs.update`.
    private static func update(_ doc: Document, _ obj: ObjId, _ current: [String: JSONValue], _ wanted: [String: JSONValue]) throws -> Bool {
        var changed = false
        for key in Set(current.keys).subtracting(wanted.keys) { try doc.delete(obj: obj, key: key); changed = true }
        for (key, value) in wanted.sorted(by: { $0.key < $1.key }) {
            let now = current[key]
            if now == value { continue }
            let existing = try doc.get(obj: obj, key: key)
            switch (value, now, existing) {
            case (.object(let wantedMap), .object(let nowMap)?, .Object(let id, .Map)?):
                if try update(doc, id, nowMap, wantedMap) { changed = true }
            case (.array(let items), _, .Object(let id, .List)?) where keyed(items) != nil:
                if try updateList(doc, id, items) { changed = true }
            default:
                try put(doc, obj, key, value); changed = true
            }
        }
        return changed
    }

    /// The `file` of each entry, when every entry is an object with a distinct one, as in `attachments`.
    private static func keyed(_ items: [JSONValue]) -> [String]? {
        var keys: [String] = []
        for item in items {
            guard let file = item.object?["file"]?.string else { return nil }
            keys.append(file)
        }
        return Set(keys).count == keys.count ? keys : nil
    }

    /// Makes `list` hold `wanted` (entries told apart by `file`), deleting, inserting and updating entries in place.
    private static func updateList(_ doc: Document, _ list: ObjId, _ wanted: [JSONValue]) throws -> Bool {
        guard let keys = keyed(wanted) else { return false }
        let wantedKeys = Set(keys)
        func fileAt(_ i: UInt64) -> String? {
            guard case .Object(let id, .Map)? = try? doc.get(obj: list, index: i) else { return nil }
            return string(try? doc.get(obj: id, key: "file"))
        }
        var changed = false
        var seen = Set<String>()
        var i: UInt64 = 0
        while i < doc.length(obj: list) {
            if let file = fileAt(i), wantedKeys.contains(file), seen.insert(file).inserted { i += 1 }
            else { try doc.delete(obj: list, index: i); changed = true }
        }
        for (index, item) in wanted.enumerated() {
            let at = UInt64(index)
            let key = keys[index]
            if fileAt(at) == key, case .Object(let id, .Map)? = try doc.get(obj: list, index: at) {
                if try update(doc, id, (try json(doc, .Object(id, .Map))).object ?? [:], item.object ?? [:]) { changed = true }
                continue
            }
            var later = at + 1
            while later < doc.length(obj: list) {
                if fileAt(later) == key { try doc.delete(obj: list, index: later); break }
                later += 1
            }
            try insert(doc, list, at, item)
            changed = true
        }
        return changed
    }

    private static func put(_ doc: Document, _ obj: ObjId, _ key: String, _ value: JSONValue) throws {
        switch value {
        case .object(let o):
            let id = try doc.putObject(obj: obj, key: key, ty: .Map)
            for (k, v) in o.sorted(by: { $0.key < $1.key }) { try put(doc, id, k, v) }
        case .array(let a):
            let id = try doc.putObject(obj: obj, key: key, ty: .List)
            for (i, v) in a.enumerated() { try insert(doc, id, UInt64(i), v) }
        default:
            try doc.put(obj: obj, key: key, value: scalar(value))
        }
    }

    private static func insert(_ doc: Document, _ list: ObjId, _ index: UInt64, _ value: JSONValue) throws {
        switch value {
        case .object(let o):
            let id = try doc.insertObject(obj: list, index: index, ty: .Map)
            for (k, v) in o.sorted(by: { $0.key < $1.key }) { try put(doc, id, k, v) }
        case .array(let a):
            let id = try doc.insertObject(obj: list, index: index, ty: .List)
            for (i, v) in a.enumerated() { try insert(doc, id, UInt64(i), v) }
        default:
            try doc.insert(obj: list, index: index, value: scalar(value))
        }
    }

    private static func scalar(_ value: JSONValue) -> ScalarValue {
        switch value {
        case .string(let s): return .String(s)
        case .bool(let b): return .Boolean(b)
        case .number(let n): return n.rounded() == n && abs(n) < 9e15 ? .Int(Int64(n)) : .F64(n)
        default: return .Null
        }
    }

    static func json(_ doc: Document, _ value: Value, at heads: Set<ChangeHash>? = nil) throws -> JSONValue {
        switch value {
        case .Object(let id, .Map):
            var o: [String: JSONValue] = [:]
            let entries = if let heads { try doc.mapEntriesAt(obj: id, heads: heads) } else { try doc.mapEntries(obj: id) }
            for (key, item) in entries { o[key] = try json(doc, item, at: heads) }
            return .object(o)
        case .Object(let id, .List):
            let items = if let heads { try doc.valuesAt(obj: id, heads: heads) } else { try doc.values(obj: id) }
            return .array(try items.map { try json(doc, $0, at: heads) })
        case .Object(let id, .Text):
            return .string(try textValue(doc, id, at: heads))
        case .Scalar(let scalar):
            switch scalar {
            case .String(let s): return .string(s)
            case .Boolean(let b): return .bool(b)
            case .Int(let i): return .number(Double(i))
            case .Uint(let i): return .number(Double(i))
            case .F64(let d): return .number(d)
            case .Counter(let i): return .number(Double(i))
            case .Timestamp(let date): return .number(date.timeIntervalSince1970 * 1000)
            default: return .null
            }
        default:
            return .null
        }
    }

    private static func string(_ value: Value?) -> String? {
        if case .Scalar(.String(let s))? = value { return s }
        return nil
    }

    private static func number(_ value: Value?) -> Int64? {
        switch value {
        case .Scalar(.Int(let i))?: return i
        case .Scalar(.Uint(let i))?: return Int64(clamping: i)
        case .Scalar(.F64(let d))?: return Int64(d)
        case .Scalar(.Timestamp(let date))?: return Int64(date.timeIntervalSince1970 * 1000)
        default: return nil
        }
    }

    private static func decimal(_ value: Value?) -> Double? {
        if case .Scalar(.F64(let d))? = value { return d }
        return number(value).map(Double.init)
    }

    private static func text(_ value: JSONValue?) -> String? {
        switch value {
        case .string(let s)?: return s
        case .number(let n)?: return n.rounded() == n ? String(Int64(n)) : String(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return nil
        }
    }

    private static func list(_ value: JSONValue?) -> [String] {
        let items: [String]
        switch value {
        case .array(let a)?: items = a.compactMap { text($0) }
        case nil, .null?: items = []
        default: items = (text(value) ?? "").split(separator: ",").map(String.init)
        }
        return items.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    static func millis(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }
}
