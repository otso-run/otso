import Foundation
import WidgetKit
import Observation
import OtsoKit

/// The optional second connection beside the website: an Otso server on the person's Mac, paired with `otso pair`.
@MainActor @Observable
final class OtsoServerStore {
    typealias Link = OtsoServerLink

    private(set) var link: Link? = OtsoServerLink.saved()
    private(set) var info: OtsoServerInfo?
    /// A pairing link waiting for the person to confirm it.
    var pending: OtsoPairing?
    var connecting = false
    var problem: String?

    var isConnected: Bool { link != nil }
    var host: String? {
        guard let server = link?.server else { return nil }
        guard let host = server.host else { return server.absoluteString }
        return server.port.map { "\(host):\($0)" } ?? host
    }

    var client: OtsoServerClient? { link?.client }

    private static func account(_ server: URL) -> String { OtsoServerLink.account(server) }

    /// Opens an otso://pair link: it is shown for confirmation, never used silently.
    func receive(_ url: URL) {
        do { pending = try OtsoPairing.parse(url) } catch { problem = error.localizedDescription }
    }

    /// The text of a pairing link, pasted in Settings.
    func receive(text: String) throws {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else { throw OtsoError("Paste the link that otso pair printed.") }
        pending = try OtsoPairing.parse(url)
    }

    func confirm() async {
        guard let pairing = pending else { return }
        connecting = true; defer { connecting = false }
        do {
            let api = try await OtsoServerClient.discover(pairing.server)
            let info = try await OtsoServerClient(api: api, token: pairing.token).info()
            if let old = link, old.server != pairing.server {
                try? Keychain.delete(Self.account(old.server))
                // What was saved came from the other Mac.
                SharedStorage.archive.clear()
                WidgetCenter.shared.reloadAllTimelines()
            }
            try Keychain.save(pairing.token, for: Self.account(pairing.server))
            let link = Link(server: pairing.server, api: api, name: pairing.name)
            try SharedStorage.write(link, key: OtsoServerLink.storageKey)
            self.link = link
            self.info = info
            pending = nil
        } catch {
            problem = error.localizedDescription
        }
    }

    /// Reads what the server offers. Kept quiet when the Mac is out of reach, since that is often expected.
    func refresh() async {
        guard let client else { return }
        do { info = try await client.info() }
        catch let error as OtsoError where error.status == 401 { problem = error.message }
        catch {}
    }

    func disconnect() {
        if let link { try? Keychain.delete(Self.account(link.server)) }
        SharedStorage.defaults.removeObject(forKey: OtsoServerLink.storageKey)
        // The saved copies are of that server's archive; they go with it.
        SharedStorage.archive.clear()
        WidgetCenter.shared.reloadAllTimelines()
        link = nil; info = nil
    }

    #if DEBUG
    /// The made-up archive in scripts/fixture_server.py, for UI tests and screenshots.
    func useFixture() {
        let server = URL(string: "http://localhost:8765")!
        try? Keychain.save("otso_fixture", for: Self.account(server))
        link = Link(server: server, api: server.appendingPathComponent("api/v1"), name: "Phone")
    }
    #endif

    /// A feature is offered when the server lists it. Before the first answer, assume the v1 basics.
    /// Capture needs the server to say so, since older servers don't take it.
    var canCapture: Bool { info?.canCapture ?? false }

    func offers(_ feature: String) -> Bool { info?.has(feature) ?? ["search", "documents", "on-this-day", "sources"].contains(feature) }
}
