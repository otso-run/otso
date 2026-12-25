import Foundation
import OtsoKit

enum SharedStorage {
    static let group = "group.run.otso.app"
    static var root: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Otso")
    }
    static var drafts: DraftStore { DraftStore(directory: root.appendingPathComponent("Drafts")) }
    /// The local copy of a site's posts. The share extension reads it for tag suggestions.
    static func library(for me: URL) -> LibraryStore? {
        guard let host = me.host else { return nil }
        let name = host + (me.path == "/" ? "" : me.path.replacingOccurrences(of: "/", with: "_"))
        return LibraryStore(file: root.appendingPathComponent("Library").appendingPathComponent(name + ".json"))
    }
    /// The tags the site's posts use, for suggestions when posts aren't kept on this device.
    static var siteTags: SiteTags { SiteTags(file: root.appendingPathComponent("site-tags.json")) }
    /// What the app last saw from the Otso server, for offline use and the On This Day widget.
    static var archive: OtsoArchiveCache { OtsoArchiveCache(directory: root.appendingPathComponent("Archive")) }
    static var defaults: UserDefaults { UserDefaults(suiteName: group) ?? .standard }
    static func read<T: Decodable>(_ type: T.Type, key: String) -> T? {
        defaults.data(forKey:key).flatMap { try? JSONDecoder().decode(type, from:$0) }
    }
    static func write<T: Encodable>(_ value: T, key: String) throws { defaults.set(try JSONEncoder().encode(value), forKey:key) }
}
