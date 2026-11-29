import Foundation
import OtsoKit

/// The paired Otso server, as the app and the share extension both read it: the link in shared storage, the token in the shared keychain.
struct OtsoServerLink: Codable, Equatable {
    var server: URL
    var api: URL
    var name: String?

    static let storageKey = "otsoServer"
    static func account(_ server: URL) -> String { "otso-server:" + server.absoluteString }

    static func saved() -> OtsoServerLink? { SharedStorage.read(OtsoServerLink.self, key: storageKey) }

    var client: OtsoServerClient? {
        guard let token = try? Keychain.token(for: Self.account(server)) else { return nil }
        return OtsoServerClient(api: api, token: token)
    }
}
