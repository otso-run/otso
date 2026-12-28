import Foundation
import CryptoKit
import Automerge

/// Which change came after which in a document's history, read from its encoded changes. Automerge's own
/// `change(hash:)` stops the app when it fails inside, so it isn't used. As the Android app's `DraftHistory`.
enum DraftHistory {
    struct Unreadable: Error {}

    private static let change: UInt8 = 1
    private static let compressed: UInt8 = 2

    /// Each change's parents. `changes` are encoded changes one after another, in Automerge's binary format
    /// (automerge.org/automerge-binary-format-spec): magic bytes, checksum, type, length and contents.
    static func parents(_ changes: Data) throws -> [ChangeHash: Set<ChangeHash>] {
        var history: [ChangeHash: Set<ChangeHash>] = [:]
        var rest = Reader(changes)
        while !rest.isEmpty {
            _ = try rest.take(8)
            let type = try rest.byte()
            let size = try rest.length()
            var contents = try rest.take(size)
            if type == compressed {
                contents = try (contents as NSData).decompressed(using: .zlib) as Data
            } else if type != change {
                throw Unreadable()
            }
            // A compressed change has the hash it has uncompressed.
            var digest = SHA256()
            digest.update(data: [change] + encoded(contents.count))
            digest.update(data: contents)
            var body = Reader(contents)
            let count = try body.length()
            guard count <= contents.count / 32 else { throw Unreadable() }
            guard let hash = Data(digest.finalize()).heads()?.first,
                  let parents = try body.take(count * 32).heads() else { throw Unreadable() }
            history[hash] = parents
        }
        return history
    }

    /// A length as unsigned LEB128.
    private static func encoded(_ value: Int) -> [UInt8] {
        var out: [UInt8] = []
        var rest = value
        repeat {
            let byte = UInt8(rest & 0x7f)
            rest >>= 7
            out.append(rest == 0 ? byte : byte | 0x80)
        } while rest != 0
        return out
    }

    private struct Reader {
        private var data: Data
        init(_ data: Data) { self.data = data }
        var isEmpty: Bool { data.isEmpty }

        mutating func take(_ count: Int) throws -> Data {
            guard count <= data.count else { throw Unreadable() }
            defer { data = data.dropFirst(count) }
            return Data(data.prefix(count))
        }

        mutating func byte() throws -> UInt8 { try take(1)[0] }

        mutating func length() throws -> Int {
            var value = 0
            for shift in stride(from: 0, to: 35, by: 7) {
                let next = try byte()
                value |= Int(next & 0x7f) << shift
                if next & 0x80 == 0 { return value }
            }
            throw Unreadable()
        }
    }
}
