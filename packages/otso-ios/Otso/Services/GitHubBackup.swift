import SwiftUI
import Observation
import OtsoKit

/// Keeps drafts in a GitHub repository the person picks, both ways: drafts saved here are written there, and drafts written
/// there by the reMarkable, an Android phone or another iPhone are read in. Separate from posting to their site.
@MainActor @Observable
final class GitHubBackup {
    /// The draft open in the composer, which is never replaced under the cursor. Set by the app.
    @ObservationIgnored var openDraft: () -> UUID? = { nil }
    /// Called after drafts were added, changed or removed from the repository. Set by the app.
    @ObservationIgnored var pulled: () -> Void = {}
    struct Connection: Codable, Equatable {
        var login: String
        var repository: GitHubRepository?
        var folder = "drafts"
    }

    private(set) var connection: Connection? = SharedStorage.read(Connection.self, key: "github")
    private(set) var syncing = false
    private(set) var synced: Date? = SharedStorage.defaults.object(forKey: "githubSynced") as? Date
    /// The last failure, shown in Settings. Drafts stay on the device and are tried again on the next save.
    private(set) var problem: String?
    /// GitHub turned the saved sign-in away, or it is missing from Keychain. Settings then offers to sign in again, which
    /// keeps the repository, the folder and what has already been synced.
    private(set) var needsSignIn = false
    /// What has been written to the repository, so drafts can link to their files.
    private(set) var mirror: DraftMirror? = SharedStorage.read(DraftMirror.self, key: "githubMirror")
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var again = false
    /// Drafts with a newer version on GitHub, held back while open in the composer.
    @ObservationIgnored private var waiting: Set<UUID> = []

    /// A newer version of a draft held back while it was open is read once the composer closes.
    func composerClosed() { if !waiting.isEmpty { schedule() } }

    init() {
        if connection != nil && tokenMissing { needsSignIn = true; problem = GitHubBackup.signInAgain }
    }

    static let signInAgain = "GitHub no longer accepts this sign-in. Sign in again to keep syncing."

    private static let keychainAccount = "github:token"

    /// The OAuth app's public client ID, from `OTSO_GITHUB_CLIENT_ID`. Without one, only a token can be used.
    static let clientID: String? = {
        let value = (Bundle.main.object(forInfoDictionaryKey: "OtsoGitHubClientID") as? String ?? "").trimmingCharacters(in: .whitespaces)
        return value.isEmpty ? nil : value
    }()

    var isOn: Bool { connection?.repository != nil }

    private var client: GitHubClient? {
        (try? Keychain.token(for: GitHubBackup.keychainAccount)).map(GitHubClient.init(token:))
    }

    /// Keychain has no token at all. A token that can't be read yet, as when the app is woken in the background before the
    /// phone's first unlock after a restart, isn't missing and mustn't ask the person to sign in again.
    private var tokenMissing: Bool {
        do { return try Keychain.token(for: GitHubBackup.keychainAccount) == nil } catch { return false }
    }

    private static let unreadable = "Couldn’t read your GitHub sign-in from Keychain. Unlock your device and try again."

    // MARK: Signing in

    func startSignIn() async throws -> GitHubDeviceCode {
        guard let clientID = GitHubBackup.clientID else { throw OtsoError("This build has no GitHub client ID. Use a token instead.") }
        return try await GitHubDeviceFlow.start(clientID: clientID)
    }

    func finishSignIn(_ code: GitHubDeviceCode) async throws {
        guard let clientID = GitHubBackup.clientID else { return }
        try await signIn(token: try await GitHubDeviceFlow.token(clientID: clientID, code: code))
    }

    func signIn(token: String) async throws {
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { throw OtsoError("Enter a token.") }
        let login = try await GitHubClient(token: token).login()
        try Keychain.save(token, for: GitHubBackup.keychainAccount)
        // Signing in again as the same account keeps the repository, the folder and what was synced. Another account
        // picks its repository again.
        if connection?.login.caseInsensitiveCompare(login) != .orderedSame { save(Connection(login: login)) }
        needsSignIn = false
        problem = nil
        schedule(after: .zero)
    }

    /// Forgets the sign-in and the repository. Files already in the repository stay there.
    func disconnect() {
        pending?.cancel(); pending = nil
        try? Keychain.delete(GitHubBackup.keychainAccount)
        SharedStorage.defaults.removeObject(forKey: "github")
        SharedStorage.defaults.removeObject(forKey: "githubMirror")
        SharedStorage.defaults.removeObject(forKey: "githubSynced")
        connection = nil; synced = nil; problem = nil; mirror = nil; needsSignIn = false
    }

    /// The draft's Markdown file on github.com, once it has been copied to the chosen repository.
    func webURL(for draft: Draft) -> URL? {
        guard let repository = connection?.repository, let mirror, mirror.repository == repository.fullName,
              let path = mirror.markdownPath(for: draft.id) else { return nil }
        return repository.webURL(for: path)
    }

    // MARK: Repository

    func repositories() async throws -> [GitHubRepository] {
        try await signedIn { try await $0.repositories() }
    }

    func createRepository(named name: String) async throws -> GitHubRepository {
        try await signedIn { try await $0.createPrivateRepository(named: name) }
    }

    /// Runs a call with the saved sign-in, and asks for a new one when GitHub turns it away.
    private func signedIn<T>(_ work: (GitHubClient) async throws -> T) async throws -> T {
        guard let client else {
            guard tokenMissing else { throw OtsoError(GitHubBackup.unreadable) }
            rejected(); throw OtsoError(GitHubBackup.signInAgain)
        }
        do { return try await work(client) }
        catch let error as OtsoError where error.status == 401 { rejected(client); throw OtsoError(GitHubBackup.signInAgain) }
    }

    /// The token was revoked, expired or lost. Drafts stay here and sync again once the person signs in.
    /// A 401 for a token that a new sign-in has since replaced says nothing about the new one, so it is ignored.
    private func rejected(_ used: GitHubClient? = nil) {
        guard connection != nil else { return }
        if let used, let current = client?.token, current != used.token { return }
        needsSignIn = true
        problem = GitHubBackup.signInAgain
    }

    /// Starts copying every draft to this repository.
    func choose(_ repository: GitHubRepository) {
        guard var connection else { return }
        connection.repository = repository
        save(connection)
        problem = nil
        schedule(after: .zero)
    }

    func setFolder(_ folder: String) {
        guard var connection else { return }
        let folder = DraftMirror.normalize(folder)
        guard folder != connection.folder else { return }
        connection.folder = folder
        save(connection)
        schedule(after: .zero)
    }

    private func save(_ connection: Connection) {
        self.connection = connection
        try? SharedStorage.write(connection, key: "github")
    }

    // MARK: Syncing

    /// Sends draft changes shortly, so several saves in a row become one pass.
    func schedule(after delay: Duration = .seconds(1)) {
        guard isOn else { return }
        if syncing { again = true; return }
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.sync()
        }
    }

    func sync() async {
        guard let connection, let repository = connection.repository, !syncing else { return }
        guard let client else { if tokenMissing { rejected() }; return }
        syncing = true
        let background = UIApplication.shared.beginBackgroundTask(withName: "GitHub drafts")
        defer {
            syncing = false
            UIApplication.shared.endBackgroundTask(background)
            if again { again = false; schedule() }
        }
        var mirror = SharedStorage.read(DraftMirror.self, key: "githubMirror") ?? DraftMirror(repository: repository.fullName, folder: connection.folder)
        // Another repository or folder starts over. What is in the old one stays there.
        if mirror.repository != repository.fullName || mirror.folder != DraftMirror.normalize(connection.folder) {
            mirror = DraftMirror(repository: repository.fullName, folder: connection.folder)
        }
        do {
            // Drafts from other devices first, so a draft changed there isn't overwritten by the copy here.
            var deferred: Set<UUID> = []
            try await pull(client, into: &mirror, deferring: &deferred)
            // A draft whose newer version waits until it's closed isn't written either, or it would replace that version.
            waiting = deferred
            let steps = mirror.plan(try SharedStorage.drafts.load()).filter { !deferred.contains($0.id) }
            if !steps.isEmpty {
                // A repository made public since it was chosen should say so in Settings.
                let current = try await client.repository(repository.fullName)
                if current != repository, self.connection?.repository == repository { var updated = connection; updated.repository = current; save(updated) }
            }
            for step in steps {
                for write in step.writes {
                    try stillWriting(to: mirror)
                    let sha = try await client.put(write.path, write.data, message: "Save draft: \(step.title)",
                                                   sha: mirror.drafts[step.id.uuidString]?.files[write.path], in: mirror.repository)
                    try stillWriting(to: mirror)
                    mirror.wrote(write.path, sha: sha, for: step.id)
                    store(mirror)
                }
                for removal in step.removals {
                    try stillWriting(to: mirror)
                    try await client.delete(removal.path, message: "Remove draft: \(step.title)", sha: removal.sha, in: mirror.repository)
                    try stillWriting(to: mirror)
                    mirror.removed(removal.path, for: step.id)
                    store(mirror)
                }
                mirror.finished(step)
                store(mirror)
            }
            problem = nil
            needsSignIn = false
            synced = Date(); SharedStorage.defaults.set(synced, forKey: "githubSynced")
        } catch is CancellationError {
        } catch let error as OtsoError where error.status == 401 {
            rejected(client)
        } catch {
            problem = error.localizedDescription
        }
    }

    /// Reads the folder and brings in what other devices changed: new drafts, edits to drafts unchanged here, and removals.
    /// A draft changed in both places keeps this device's copy, and the other one arrives as its own draft.
    private func pull(_ client: GitHubClient, into mirror: inout DraftMirror, deferring deferred: inout Set<UUID>) async throws {
        let prefix = mirror.folder.isEmpty ? "" : mirror.folder + "/"
        let repository = mirror.repository, folder = mirror.folder
        // A missing folder is an empty one only if the repository is still there; otherwise every draft would look deleted.
        var items: [GitHubClient.Item] = []
        if let listed = try await client.list(mirror.folder, in: repository) { items = listed } else { _ = try await client.repository(repository) }
        let remote = Dictionary(items.filter { $0.isFile && $0.path.hasSuffix(".md") }.map { ($0.path, $0.sha) }, uniquingKeysWith: { a, _ in a })
        var media: [String: String] = [:]
        if items.contains(where: { !$0.isFile && $0.path == prefix + "media" }) {
            for item in try await client.list(prefix + "media", in: repository) ?? [] where item.isFile { media[item.path] = item.sha }
        }
        let pull = mirror.reconcile(remote, drafts: try SharedStorage.drafts.load(), complete: items.count < GitHubClient.listLimit)
        let open = openDraft()
        var count = 0
        // Drafts already saved are shown even if a later file can't be read.
        defer { if count > 0 { pulled() } }

        func read(_ path: String, id: UUID) async throws -> (draft: Draft, files: [String])? {
            guard let data = try await client.read(path, in: repository),
                  let parsed = DraftExport.parse(String(decoding: data, as: UTF8.self), id: id) else { return nil }
            var draft = parsed.draft
            var attachments: [Attachment] = [], files: [String] = []
            for (attachment, file) in zip(parsed.draft.attachments, parsed.files) {
                try stillWriting(to: repository, folder: folder)
                // A picture missing from the repository is left out rather than holding up the draft.
                guard let data = try await client.read(prefix + file, in: repository) else { continue }
                var attachment = attachment; attachment.data = data
                attachments.append(attachment); files.append(file)
            }
            draft.attachments = attachments
            // Its date is when the file last changed there, not when it was read here.
            if let changed = try await client.changed(path, in: repository) { draft.modified = changed }
            return (draft, files)
        }

        for path in pull.imports {
            try stillWriting(to: repository, folder: folder)
            guard let found = try await read(path, id: DraftExport.id(importing: path)) else { continue }
            try stillWriting(to: repository, folder: folder)
            try SharedStorage.drafts.save(found.draft)
            mirror.read(found.draft, path: path, sha: remote[path] ?? "", files: found.files, media: media); store(mirror)
            count += 1
        }
        // The person may have opened or edited a draft while files were being read, so each is checked again just before it
        // is replaced or removed. One that changed meanwhile keeps its edits, and the other version arrives beside it.
        func stillUnchanged(_ id: UUID) -> Bool {
            guard id != openDraft(), let current = try? SharedStorage.drafts.load().first(where: { $0.id == id }) else { return false }
            return mirror.unchanged(current)
        }
        /// What only this device knows about a draft: how the post looked when it was opened for editing, its social text,
        /// and its place in the person's own order.
        func local(_ id: UUID?) -> Draft? { id.flatMap { id in try? SharedStorage.drafts.load().first(where: { $0.id == id }) } }
        func keepingLocal(_ draft: Draft, from id: UUID?) -> Draft {
            var draft = draft
            if let local = local(id) { draft.original = local.original; draft.socialCopy = local.socialCopy; draft.position = local.position }
            return draft
        }
        func keepBeside(_ draft: Draft) throws {
            var copy = draft
            copy.id = UUID()
            copy.title = (draft.title.isEmpty ? String(draft.displayTitle.prefix(40)) : draft.title) + " (other device)"
            try SharedStorage.drafts.save(copy)
        }
        for (id, path) in pull.updates.sorted(by: { $0.value < $1.value }) {
            // The open draft is read on a later pass, once it's closed.
            if id == open { deferred.insert(id); continue }
            try stillWriting(to: repository, folder: folder)
            guard let found = try await read(path, id: id) else { continue }
            try stillWriting(to: repository, folder: folder)
            if !stillUnchanged(id) {
                if id == openDraft() { deferred.insert(id); continue }
                // Now a conflict: this copy is written over the file, knowing its current version.
                try keepBeside(keepingLocal(found.draft, from: id)); count += 1
                mirror.wrote(path, sha: remote[path] ?? "", for: id); store(mirror)
                continue
            }
            let kept = keepingLocal(found.draft, from: id)
            try SharedStorage.drafts.save(kept)
            mirror.read(kept, path: path, sha: remote[path] ?? "", files: found.files, media: media); store(mirror)
            count += 1
        }
        for path in pull.conflicts {
            try stillWriting(to: repository, folder: folder)
            guard let draft = try await read(path, id: UUID())?.draft else { continue }
            try stillWriting(to: repository, folder: folder)
            // The other version is a new draft, written as a file of its own; this copy is written over the file.
            let owner = mirror.drafts.first(where: { $0.value.files[path] != nil }).flatMap { UUID(uuidString: $0.key) }
            try keepBeside(keepingLocal(draft, from: owner))
            if let owner { mirror.wrote(path, sha: remote[path] ?? "", for: owner); store(mirror) }
            count += 1
        }
        for id in pull.deletions {
            try stillWriting(to: repository, folder: folder)
            if id == openDraft() { deferred.insert(id); continue }
            guard stillUnchanged(id) else { continue }
            try SharedStorage.drafts.delete(id)
            mirror.drafts[id.uuidString] = nil; store(mirror)
            count += 1
        }
        // A draft here whose file is already there, as after signing in again, takes the file over; this copy is written.
        for (id, path) in pull.matches { try stillWriting(to: repository, folder: folder); mirror.wrote(path, sha: remote[path] ?? "", for: id); store(mirror) }
        if !pull.forget.isEmpty { try stillWriting(to: repository, folder: folder); mirror.forget(pull.forget); store(mirror) }
    }

    private func stillWriting(to repository: String, folder: String) throws {
        try Task.checkCancellation()
        guard let connection, connection.repository?.fullName == repository, DraftMirror.normalize(connection.folder) == folder else { throw CancellationError() }
    }

    /// Stops a pass when the person disconnects or picks another repository or folder while it runs.
    private func stillWriting(to mirror: DraftMirror) throws {
        try Task.checkCancellation()
        guard let connection, connection.repository?.fullName == mirror.repository, DraftMirror.normalize(connection.folder) == mirror.folder else { throw CancellationError() }
    }

    #if DEBUG
    /// For UI tests: a repository whose sign-in GitHub has turned away. Kept in memory only, so other tests start signed out.
    func useExpiredFixture() {
        connection = Connection(login: "octocat", repository: GitHubRepository(fullName: "octocat/drafts", isPrivate: true))
        rejected()
    }
    #endif

    private func store(_ mirror: DraftMirror) {
        self.mirror = mirror
        try? SharedStorage.write(mirror, key: "githubMirror")
    }
}
