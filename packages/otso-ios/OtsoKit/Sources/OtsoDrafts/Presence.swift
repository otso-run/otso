import Foundation
import Automerge
import OtsoKit

/// Where a device's caret is in a draft open on several devices: the presence frames the drafts hub relays over a
/// draft's live socket (packages/otso-drafts-hub, README, Cursors). Nothing about them is stored.
public struct Presence: Equatable, Sendable {
    /// The hub's name for the other device's socket.
    public var peer: String
    /// What to show beside its caret.
    public var name: String
    /// An Automerge cursor on the draft's `body` text, as text (`CursorText`).
    public var cursor: String?
    /// The caret's position in the body in Unicode code points, for when the cursor can't be found.
    public var index: Int?
    /// The device closed the draft or dropped off.
    public var gone: Bool

    public init(peer: String, name: String, cursor: String? = nil, index: Int? = nil, gone: Bool = false) {
        self.peer = peer; self.name = name; self.cursor = cursor; self.index = index; self.gone = gone
    }

    /// A text frame from the hub, or nil when it isn't a presence message.
    public static func parse(_ text: String) -> Presence? {
        guard text.utf8.count <= 4096,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              object["type"] as? String == "presence",
              let peer = object["peer"] as? String, !peer.isEmpty else { return nil }
        let name = (object["name"] as? String).flatMap { $0.isEmpty ? nil : String($0.prefix(60)) } ?? "Another device"
        let cursor = (object["cursor"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        var index: Int?
        if let number = object["index"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            let value = number.doubleValue
            if value >= 0, value == value.rounded(), value < Double(Int32.max) { index = Int(value) }
        }
        return Presence(peer: peer, name: name, cursor: cursor, index: index, gone: object["gone"] as? Bool == true)
    }

    /// The frame this device sends when its caret moves: `{"type":"presence","name":…,"cursor":…,"index":…}`.
    public static func message(name: String, cursor: String?, index: Int) -> String {
        var object: [String: Any] = ["type": "presence", "name": String(name.prefix(60)), "index": max(0, index)]
        if let cursor { object["cursor"] = cursor }
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}

extension DraftDocs {
    /// The body's text, and its Automerge object when it is collaborative text (older documents may hold a plain string).
    private static func body(_ doc: Document) -> (id: ObjId?, text: String) {
        switch try? doc.get(obj: .ROOT, key: "body") {
        case .Object(let id, .Text)?: return (id, (try? doc.text(obj: id)) ?? "")
        case .Scalar(.String(let value))?: return (nil, value)
        default: return (nil, "")
        }
    }

    /// The body as the document reads now.
    public static func bodyText(_ doc: Document) -> String { body(doc).text }

    /// A caret `offset` UTF-16 units into the body (as text views count): its Automerge cursor, written as the other
    /// apps write cursors, and its index in code points. The very end has no character to point at, so no cursor.
    public static func cursor(_ doc: Document, offset: Int) -> (cursor: String?, index: Int) {
        let (id, text) = body(doc)
        let index = codePoints(text, upTo: offset)
        guard let id, index < text.unicodeScalars.count,
              let cursor = try? doc.cursor(obj: id, position: UInt64(index)) else { return (nil, index) }
        return (CursorText.string(cursor), index)
    }

    /// Where another device's caret is in the body now, in UTF-16 units: its cursor when this document has the
    /// character it points at, else its index. Nil when neither says.
    public static func offset(_ doc: Document, cursor: String?, index: Int?) -> Int? {
        let (id, text) = body(doc)
        var found: Int?
        if let id, let cursor, let parsed = CursorText.cursor(cursor), let position = try? doc.position(obj: id, cursor: parsed) {
            found = Int(position)
        }
        guard let at = found ?? index else { return nil }
        return utf16Offset(text, codePoints: min(max(at, 0), text.unicodeScalars.count))
    }

    /// Code points before a UTF-16 offset. An offset inside a surrogate pair counts the whole character.
    static func codePoints(_ text: String, upTo offset: Int) -> Int {
        var units = 0, count = 0
        for scalar in text.unicodeScalars {
            if units >= offset { break }
            units += UTF16.width(scalar)
            count += 1
        }
        return count
    }

    /// The UTF-16 offset of the code point at `codePoints`.
    static func utf16Offset(_ text: String, codePoints: Int) -> Int {
        text.unicodeScalars.prefix(max(0, codePoints)).reduce(0) { $0 + UTF16.width($1) }
    }
}

/// Automerge cursors written as text, the way the JavaScript, Java and Rust bindings write them, so every app can read
/// the others' cursors: `<counter>@<actor in hex>` (with `-` first for a cursor that moves back when its character is
/// deleted), `s` for the start and `e` for the end. automerge-swift only gives a cursor's bytes, as hex, so this turns
/// those into text and back.
public enum CursorText {
    /// The cursor as text, or nil when its bytes are in a form this doesn't know.
    public static func string(_ cursor: Cursor) -> String? { decode(hex(cursor.description)) }

    /// A cursor from its text, or nil when the text isn't one.
    public static func cursor(_ text: String) -> Cursor? { encode(text).flatMap(make) }

    // Rust automerge's `Cursor::to_bytes`, version 1: 0x01, then 0x01 (start), 0x02 (end), or 0x03 followed by the
    // actor's length (LEB128), the actor, the counter (LEB128) and 0x01 (move before) or 0x02 (move after).

    static func decode(_ bytes: [UInt8]?) -> String? {
        guard let bytes, bytes.count >= 2, bytes[0] == 1 else { return nil }
        switch bytes[1] {
        case 1: return bytes.count == 2 ? "s" : nil
        case 2: return bytes.count == 2 ? "e" : nil
        case 3:
            var at = 2
            guard let length = leb128(bytes, &at), length > 0, length <= 64, at + Int(length) <= bytes.count else { return nil }
            let actor = bytes[at..<(at + Int(length))].map { String(format: "%02x", $0) }.joined()
            at += Int(length)
            guard let counter = leb128(bytes, &at), at == bytes.count - 1, [1, 2].contains(bytes[at]) else { return nil }
            return (bytes[at] == 1 ? "-" : "") + "\(counter)@\(actor)"
        default: return nil
        }
    }

    static func encode(_ text: String) -> [UInt8]? {
        if text == "s" { return [1, 1] }
        if text == "e" { return [1, 2] }
        var rest = Substring(text)
        let before = rest.hasPrefix("-")
        if before { rest = rest.dropFirst() }
        guard let at = rest.firstIndex(of: "@"), rest[..<at].allSatisfy(\.isASCII),
              let counter = UInt64(rest[..<at]), let actor = hex(String(rest[rest.index(after: at)...])),
              !actor.isEmpty, actor.count <= 64 else { return nil }
        return [1, 3] + leb128(UInt64(actor.count)) + actor + leb128(counter) + [before ? 1 : 2]
    }

    /// automerge-swift keeps a cursor's bytes in its only stored property and has no public way to make one from them,
    /// so the bytes are given that layout. The cursor's own description must then read back the same bytes; when the
    /// layout isn't the expected one, no cursor is made and the caret is placed by its index instead.
    static func make(_ bytes: [UInt8]) -> Cursor? {
        guard MemoryLayout<Cursor>.size == MemoryLayout<[UInt8]>.size,
              MemoryLayout<Cursor>.alignment == MemoryLayout<[UInt8]>.alignment,
              MemoryLayout<Cursor>.stride == MemoryLayout<[UInt8]>.stride else { return nil }
        let cursor = unsafeBitCast(bytes, to: Cursor.self)
        return hex(cursor.description) == bytes ? cursor : nil
    }

    static func hex(_ text: String) -> [UInt8]? {
        let digits = Array(text.utf8)
        guard digits.count % 2 == 0 else { return nil }
        var bytes: [UInt8] = []
        bytes.reserveCapacity(digits.count / 2)
        var i = 0
        while i < digits.count {
            guard let high = nibble(digits[i]), let low = nibble(digits[i + 1]) else { return nil }
            bytes.append(high << 4 | low)
            i += 2
        }
        return bytes
    }

    private static func nibble(_ c: UInt8) -> UInt8? {
        switch c {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return c - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return c - UInt8(ascii: "a") + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"): return c - UInt8(ascii: "A") + 10
        default: return nil
        }
    }

    static func leb128(_ value: UInt64) -> [UInt8] {
        var value = value, bytes: [UInt8] = []
        repeat {
            var byte = UInt8(value & 0x7f)
            value >>= 7
            if value != 0 { byte |= 0x80 }
            bytes.append(byte)
        } while value != 0
        return bytes
    }

    static func leb128(_ bytes: [UInt8], _ at: inout Int) -> UInt64? {
        var value: UInt64 = 0, shift: UInt64 = 0
        while at < bytes.count, shift < 64 {
            let byte = bytes[at]
            at += 1
            value |= UInt64(byte & 0x7f) << shift
            if byte & 0x80 == 0 { return value }
            shift += 7
        }
        return nil
    }
}
