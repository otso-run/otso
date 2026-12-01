import XCTest
@testable import OtsoKit

final class SocialCopyTests: XCTestCase {
    private let bluesky = "https://example.com/syndication/bluesky"
    private let mastodon = "https://example.com/syndication/mastodon"

    private func support() throws -> ThreadSupport {
        let json = #"{"syndication-thread":{"property":"syndication-thread","max-posts":20,"limits":{"bluesky":{"characters":300},"mastodon":{"characters":1000}},"target-properties":{"https://example.com/syndication/bluesky":"syndication-thread-bluesky","https://example.com/syndication/mastodon":"syndication-thread-mastodon"},"link-placeholder":"{link}"}}"#
        return try XCTUnwrap(try JSONDecoder().decode(ServerConfig.self, from: Data(json.utf8)).thread)
    }

    func testReadsTargetPropertiesAndTheInstanceLimit() throws {
        let support = try support()
        XCTAssertEqual(support.targetProperties[bluesky], "syndication-thread-bluesky")
        XCTAssertEqual(support.linkPlaceholder, "{link}")
        XCTAssertEqual(support.limit(for: .mastodon), 1000)
        XCTAssertTrue(support.separates([bluesky, mastodon]))
        XCTAssertFalse(support.separates([bluesky, "https://example.com/syndication/other"]))
        XCTAssertFalse(ThreadSupport().separates([bluesky]))
    }

    func testAnEmptyCopyLeavesTheTextToTheServer() throws {
        var draft = Draft(kind: .note); draft.content = "Hello"; draft.syndication = [bluesky]
        draft.socialCopy = SocialCopy()
        draft.socialCopy?.shared = ["", "  "]
        let properties = try XCTUnwrap(Payload.create(draft, thread: try support()).object?["properties"]?.object)
        XCTAssertNil(properties["syndication-thread"])
        XCTAssertNil(properties["syndication-thread-bluesky"])
    }

    func testSharedTextGoesToEveryNetworkWithTheLinkBack() throws {
        var draft = Draft(kind: .note); draft.content = "Hello"; draft.syndication = [bluesky, mastodon]
        var copy = SocialCopy(); copy.shared = ["One ", "Two"]; draft.socialCopy = copy
        let properties = try XCTUnwrap(Payload.create(draft, thread: try support()).object?["properties"]?.object)
        XCTAssertEqual(properties["syndication-thread"]?.array?.compactMap(\.string), ["One", "Two\n\n{link}"])
        // Without the link back, and to a server that doesn't fill one in, the text goes as written.
        draft.socialCopy?.linkBack = false
        XCTAssertEqual(try Payload.create(draft, thread: try support()).object?["properties"]?.object?["syndication-thread"]?.array?.compactMap(\.string), ["One", "Two"])
        draft.socialCopy?.linkBack = true
        XCTAssertEqual(try Payload.create(draft, thread: ThreadSupport()).object?["properties"]?.object?["syndication-thread"]?.array?.compactMap(\.string), ["One", "Two"])
        // A server without thread support gets only the targets.
        XCTAssertNil(try Payload.create(draft).object?["properties"]?.object?["syndication-thread"])
    }

    func testEachNetworkGetsItsOwnTextOrTheDefault() throws {
        var draft = Draft(kind: .note); draft.content = "Hello"; draft.syndication = [bluesky, mastodon]
        var copy = SocialCopy(); copy.separate = true; copy.targets = [bluesky: ["Short"], mastodon: [""]]; copy.linkBack = false
        draft.socialCopy = copy
        let properties = try XCTUnwrap(Payload.create(draft, thread: try support()).object?["properties"]?.object)
        XCTAssertEqual(properties["syndication-thread-bluesky"]?.array?.compactMap(\.string), ["Short"])
        XCTAssertNil(properties["syndication-thread-mastodon"])
        XCTAssertNil(properties["syndication-thread"])
        // A network that isn't chosen sends nothing.
        draft.syndication = [mastodon]
        XCTAssertNil(try Payload.create(draft, thread: try support()).object?["properties"]?.object?["syndication-thread-bluesky"])
    }

    func testAnEmptyPostInsideAThreadIsRefused() throws {
        var draft = Draft(kind: .note); draft.content = "Hello"; draft.syndication = [bluesky]
        var copy = SocialCopy(); copy.shared = ["One", "", "Three"]; draft.socialCopy = copy
        XCTAssertThrowsError(try Payload.create(draft, thread: try support()))
    }

    func testOldDraftsWithoutSocialTextStillDecode() throws {
        let data = try JSONEncoder().encode(Draft(kind: .note))
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object.removeValue(forKey: "socialCopy")
        let decoded = try JSONDecoder().decode(Draft.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(decoded.socialCopy)
    }

    func testCountsTheLinkBackOnTheLastPost() {
        let link = SocialText.likelyLink(site: URL(string: "https://example.com/"))
        XCTAssertTrue(link.hasPrefix("https://example.com/2026/"))
        XCTAssertEqual(SocialText.count("Hi", for: .bluesky, linking: link), 4 + link.count)
        // Mastodon counts any link as 23.
        XCTAssertEqual(SocialText.count("Hi", for: .mastodon, linking: link), 4 + 23)
        XCTAssertEqual(SocialText.count(" Hi ", for: .bluesky, linking: nil), 2)
        XCTAssertEqual(SocialText.defaultCount(title: "", text: "Hello", link: link, for: .mastodon), 5 + 2 + 23)
    }

    func testSplittingKeepsRoomForTheLink() {
        let link = "https://e.com/p"
        let fits: (String) -> Bool = { $0.count <= 40 }
        XCTAssertEqual(ThreadSplitter.split("Hello", reservingLink: link, fits: fits), ["Hello"])
        let posts = ThreadSplitter.split("First paragraph is here.\n\nSecond paragraph is right here.", reservingLink: link, fits: fits)
        XCTAssertEqual(posts, ["First paragraph is here.", "Second paragraph is right here."])
        XCTAssertFalse(posts.contains(link))
        XCTAssertEqual(ThreadSplitter.split("Hello", reservingLink: nil, fits: fits), ["Hello"])
    }

    func testSplittingAFullLastPostLeavesRoomForTheLink() {
        let link = "https://e.com/p"
        let fits: (String) -> Bool = { $0.count <= 40 }
        // One unbroken word fills the post; the last post must still fit with the link added.
        let posts = ThreadSplitter.split(String(repeating: "a", count: 40), reservingLink: link, fits: fits)
        XCTAssertEqual(posts.joined(), String(repeating: "a", count: 40))
        XCTAssertTrue(posts.dropLast().allSatisfy(fits))
        XCTAssertTrue(fits(posts.last! + "\n\n" + link))
    }
}
