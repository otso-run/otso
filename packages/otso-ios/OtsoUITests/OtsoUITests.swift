import XCTest

/// Runs against the local fixture account. Start `python3 scripts/fixture_server.py` for the publishing tests.
final class OtsoUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ arguments: [String] = [], fixture: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = (fixture ? ["--fixture"] : ["--no-release-notes"]) + arguments
        app.launch()
        return app
    }

    private func route(_ path: String, _ items: [String: String] = [:]) -> [String] {
        var components = URLComponents(string: "otso://" + path)!
        if !items.isEmpty { components.queryItems = items.map { URLQueryItem(name: $0.key, value: $0.value) } }
        // XCTest drops apostrophes from launch arguments, and a URL may have them as they are.
        return ["--route", components.url!.absoluteString.replacingOccurrences(of: "'", with: "%27")]
    }

    /// A growing text field is a text view to XCUITest on some releases and a text field on others.
    private func content(in app: XCUIApplication) -> XCUIElement {
        let view = app.textViews["composer.content"]
        return view.waitForExistence(timeout: 3) ? view : app.textFields["composer.content"]
    }

    /// Taps a button of an alert that was just typed in. The keyboard leaves for a moment after the test types, and the
    /// alert moves with it: a tap then misses, and XCTest cancels the alert as if it were in the way.
    private func tap(_ button: String, in alert: XCUIElement, of app: XCUIApplication) {
        sleep(1)
        _ = app.keyboards.firstMatch.waitForExistence(timeout: 5)
        sleep(1)
        alert.buttons[button].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 3), "\(button) should close the alert")
    }

    /// Holds New Post and picks a type.
    private func compose(_ kind: String, in app: XCUIApplication) {
        app.buttons["compose"].press(forDuration: 1)
        let item = app.buttons[kind].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5)); item.tap()
    }

    private func row(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    /// The app opens on Drafts; most of these look at the Posts tab, which has the drafts and the site's posts.
    private func showPosts(_ app: XCUIApplication) {
        let tab = app.buttons["Posts"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5)); tab.tap()
    }

    /// Before anything is set up, the Welcome screen offers both ways in.
    private func welcome(_ way: String, in app: XCUIApplication) throws {
        let card = app.buttons["welcome.\(way)"]
        guard card.waitForExistence(timeout: 5) else { throw XCTSkip("This simulator is already signed in or paired.") }
        XCTAssertTrue(app.buttons[way == "vault" ? "welcome.publish" : "welcome.vault"].exists)
        card.tap()
    }

    func testSignInTakesABareDomainAndNothingElse() throws {
        let app = launch(fixture: false)
        try welcome("publish", in: app)
        let site = app.textFields["login.site"]
        XCTAssertTrue(site.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["login.button"].isEnabled)
        XCTAssertFalse(app.textFields["login.clientID"].exists)
        site.tap(); site.typeText("example.com")
        XCTAssertTrue(app.buttons["login.button"].isEnabled)
        app.buttons["login.mode"].tap()
        XCTAssertTrue(app.secureTextFields["login.token"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["login.button"].isEnabled)
    }

    func testReleaseNotesOpenOnceAndFromSettings() {
        let app = launch(["--release-notes"])
        let done = app.buttons["whatsnew.done"]
        XCTAssertTrue(done.waitForExistence(timeout: 8))
        done.tap()
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].firstMatch.tap()
        let again = app.buttons["settings.whatsnew"]
        for _ in 0..<6 where !(again.exists && again.isHittable) { app.swipeUp() }
        XCTAssertTrue(app.staticTexts["settings.version"].label.hasPrefix("Version "))
        XCTAssertTrue(app.staticTexts["settings.version"].label.contains("Built "))
        again.tap()
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        done.tap()
        app.terminate()

        // Closed once, so it stays away on the next launch.
        let next = launch(["--release-notes-seen"])
        XCTAssertTrue(next.buttons["settings"].waitForExistence(timeout: 5))
        XCTAssertFalse(next.buttons["whatsnew.done"].waitForExistence(timeout: 3))
    }

    func testWelcomePairsWithAPastedLink() throws {
        let app = launch(fixture: false)
        try welcome("vault", in: app)
        let field = app.textFields["otso.pairLink"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["otso.pairConnect"].isEnabled)
        field.tap(); field.typeText("otso://pair?server=https%3A%2F%2Fmac.example.ts.net%3A5180&token=otso_example&name=Test")
        app.buttons["otso.pairConnect"].tap()
        // The link is only shown for confirmation; nothing connects until Connect is tapped.
        XCTAssertTrue(app.buttons["otso.connect"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "mac.example.ts.net")).firstMatch.exists)
    }

    func testDraftSavesOnCloseAndResumes() {
        let text = "A thought saved on this device \(Int(Date().timeIntervalSince1970))"
        let app = launch()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5))
        compose("Note", in: app)
        let field = content(in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText(text)
        app.buttons["close"].tap()
        let saved = row(text, in: app)
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        saved.tap()
        let resumed = content(in: app)
        XCTAssertTrue(resumed.waitForExistence(timeout: 5))
        XCTAssertEqual(resumed.value as? String, text)
    }

    /// Tags from a draft's menu, the tag chips, and Move to Top. Screenshots are test attachments.
    func testDraftsAreTaggedFilteredAndMoved() {
        func capture(_ app: XCUIApplication, _ name: String) {
            sleep(1)
            let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
        let stamp = Int(Date().timeIntervalSince1970)
        let first = "Seeds to order \(stamp)", second = "Notes on the garden beds \(stamp)"
        for text in [first, second] {
            let app = launch(route("note", ["text": text]))
            XCTAssertTrue(app.buttons["close"].waitForExistence(timeout: 5)); app.buttons["close"].tap()
            XCTAssertTrue(row(text, in: app).waitForExistence(timeout: 5)); app.terminate()
        }
        let app = launch()
        XCTAssertTrue(row(first, in: app).waitForExistence(timeout: 5))
        row(first, in: app).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Tags"].waitForExistence(timeout: 5)); capture(app, "draft-menu")
        app.buttons["Tags"].tap()
        XCTAssertTrue(app.buttons["Edit Tags…"].waitForExistence(timeout: 5)); app.buttons["Edit Tags…"].tap()
        let field = app.textFields["tags.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText("garden\(stamp),spring"); capture(app, "draft-tags")
        app.buttons["tags.done"].tap()
        let chip = app.buttons["drafts.tag.garden\(stamp)"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        chip.tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: row(second, in: app))
        waitForExpectations(timeout: 5)
        XCTAssertTrue(row(first, in: app).exists); capture(app, "drafts-filtered")
        chip.tap()
        XCTAssertTrue(row(second, in: app).waitForExistence(timeout: 5))
        // The second becomes the first in the person's own order.
        row(second, in: app).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Move to Top"].waitForExistence(timeout: 5)); app.buttons["Move to Top"].tap()
        row(first, in: app).press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Move to Top"].waitForExistence(timeout: 5)); app.buttons["Move to Top"].tap()
        sleep(1)
        XCTAssertLessThan(row(first, in: app).frame.minY, row(second, in: app).frame.minY)
        // Dragged below the other one: past its middle, and after a hold too short to open the draft's menu.
        let below = row(second, in: app).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1.2))
        row(first, in: app).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.5, thenDragTo: below, withVelocity: .slow, thenHoldForDuration: 0.5)
        sleep(1)
        XCTAssertGreaterThan(row(first, in: app).frame.minY, row(second, in: app).frame.minY)
        capture(app, "drafts-own-order")
        app.buttons["drafts.sort"].tap(); capture(app, "drafts-sort-menu")
    }

    /// The app opens on Drafts, without the site's posts; New Post starts an article, and publishing shows it in Posts.
    func testOpensOnDraftsAndNewPostIsAnArticle() {
        let text = "Tomatoes by the south wall \(Int(Date().timeIntervalSince1970))"
        let app = launch()
        func capture(_ name: String) {
            sleep(1)
            let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
        XCTAssertTrue(app.navigationBars["Drafts"].waitForExistence(timeout: 5))
        app.buttons["compose"].press(forDuration: 1)
        XCTAssertTrue(app.buttons["More"].waitForExistence(timeout: 5)); capture("new-menu")
        XCTAssertTrue(app.buttons["Article"].exists && app.buttons["Note"].exists && app.buttons["Photo"].exists)
        XCTAssertFalse(app.buttons["Bookmark"].exists)
        app.buttons["More"].tap()
        XCTAssertTrue(app.buttons["Bookmark"].waitForExistence(timeout: 5)); capture("new-menu-more")
        app.terminate(); app.launch()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5)); app.buttons["compose"].tap()
        let editor = app.textViews["article.content"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5)); editor.tap(); editor.typeText(text)
        app.buttons["close"].tap()
        XCTAssertTrue(row(text, in: app).waitForExistence(timeout: 5)); capture("drafts-tab")
        XCTAssertFalse(row("A heron on the river", in: app).exists)
        showPosts(app)
        XCTAssertTrue(row(text, in: app).waitForExistence(timeout: 5)); capture("posts-tab")
        app.buttons["Drafts"].firstMatch.tap()
        row(text, in: app).tap()
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5)); app.buttons["publish"].tap()
        XCTAssertTrue(app.buttons["posts.kind.all"].waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        // The site's posts are below the drafts, which earlier tests may have left many of.
        for _ in 0..<12 where !row(text, in: app).waitForExistence(timeout: 1) { app.swipeUp() }
        XCTAssertTrue(row(text, in: app).exists); capture("after-publishing")
    }

    func testBlankNoteCannotPostAndLeavesNoDraft() {
        let app = launch()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5))
        let before = app.cells.count
        app.buttons["compose"].tap()
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["publish"].isEnabled)
        app.buttons["close"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.cells.count, before)
    }

    func testEveryComposerOpens() {
        for kind in ["note", "photo", "reply", "article", "bookmark", "like", "repost", "event", "review", "itinerary", "code", "weight", "exercise"] {
            let app = launch(route(kind))
            XCTAssertTrue(app.buttons["close"].waitForExistence(timeout: 5), "Missing composer: " + kind)
            let bar = app.navigationBars.firstMatch
            let title = kind.capitalized
            XCTAssertTrue(app.navigationBars[title].exists || bar.buttons[title].exists || bar.staticTexts[title].exists, "Missing title: " + kind)
            app.terminate()
        }
    }

    func testPostingClosesTheComposerAndListsThePost() {
        let text = "Local fixture publishing check \(Int(Date().timeIntervalSince1970))"
        let app = launch(route("note", ["text": text]))
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["publish"].isEnabled)
        app.buttons["publish"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        XCTAssertFalse(app.buttons["publish"].exists)
        search(text, in: app)
        XCTAssertTrue(row(text, in: app).waitForExistence(timeout: 5))
    }

    func testInvalidTargetShowsInlineError() {
        let app = launch(route("like", ["url": "not a link"]))
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5))
        app.buttons["publish"].tap()
        XCTAssertTrue(app.staticTexts["composer.error"].waitForExistence(timeout: 3) || app.otherElements["composer.error"].waitForExistence(timeout: 1))
        XCTAssertTrue(app.buttons["close"].exists)
    }

    func testAppIntentPreservesText() {
        let app = launch(["--run-note-intent"])
        let field = content(in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "Intent handoff with preserved text")
    }

    func testDatedDraftSurvivesResume() {
        let text = "Dated draft regression \(Int(Date().timeIntervalSince1970))"
        let app = launch(route("note", ["text": text, "published": "2030-12-01T12:00:00-05:00"]))
        XCTAssertTrue(app.buttons["close"].waitForExistence(timeout: 5))
        app.buttons["close"].tap()
        let saved = row(text, in: app)
        XCTAssertTrue(saved.waitForExistence(timeout: 5)); saved.tap()
        XCTAssertTrue(app.buttons["details"].waitForExistence(timeout: 5))
        app.buttons["details"].tap()
        let request = app.buttons["details.request"]
        // Form rows are created lazily, so scroll the Details sheet until the row exists.
        XCTAssertTrue(app.navigationBars["Details"].waitForExistence(timeout: 5))
        for _ in 0..<6 where !request.exists || !request.isHittable { app.collectionViews.firstMatch.swipeUp() }
        XCTAssertTrue(request.waitForExistence(timeout: 5))
        request.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "2030-12-01T12:00:00-05:00")).firstMatch.waitForExistence(timeout: 5))
    }

    /// Opens Settings, flips a switch and returns to the list.
    /// Picks the default format in Settings.
    private func format(_ name: String, in app: XCUIApplication) {
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        let picker = app.buttons["settings.format"]
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.tap()
        let option = app.buttons[name].firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
    }

    private func setting(_ name: String, in app: XCUIApplication, postType: Bool = false, on: Bool) {
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        if postType {
            XCTAssertTrue(app.buttons["Post Types"].waitForExistence(timeout: 5))
            app.buttons["Post Types"].tap()
        }
        let toggle = app.switches[name]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        if (toggle.value as? String == "1") != on { toggle.switches.firstMatch.tap() }
        XCTAssertEqual(toggle.value as? String, on ? "1" : "0")
        if postType { app.navigationBars["Post Types"].buttons.firstMatch.tap() }
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
    }

    /// Filters the Posts tab, since posts sit below any drafts and lists only build rows on screen.
    private func search(_ text: String, in app: XCUIApplication) {
        showPosts(app)
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        if let value = field.value as? String, !value.isEmpty, value != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
        }
        field.typeText(text)
    }

    func testPostLibraryListsSearchesAndEdits() {
        let app = launch()
        search("heron", in: app)
        XCTAssertTrue(row("A heron on the river", in: app).waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        search("cafe", in: app)
        XCTAssertTrue(row("Trying the new café", in: app).waitForExistence(timeout: 5))
        XCTAssertFalse(row("A heron on the river", in: app).exists)
        row("Trying the new café", in: app).tap()
        let field = content(in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertEqual(field.value as? String, "Trying the new café on Atlantic")
        app.buttons["close"].firstMatch.tap()
        // An unchanged edit leaves no draft behind, so the post is listed once.
        XCTAssertTrue(row("Trying the new café", in: app).waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Trying the new café")).count, 1)
    }

    func testKindChipsNarrowThePosts() throws {
        let app = launch()
        showPosts(app)
        XCTAssertTrue(row("A heron on the river", in: app).waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        let photos = app.buttons["posts.kind.photo"]
        XCTAssertTrue(photos.waitForExistence(timeout: 5))
        photos.tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: row("Trying the new café", in: app))
        waitForExpectations(timeout: 5)
        XCTAssertTrue(row("A heron on the river", in: app).exists)
        app.buttons["posts.kind.all"].tap()
        // Drafts left by earlier tests can sit above the posts, so scroll down to find it.
        let cafe = row("Trying the new café", in: app)
        for _ in 0..<5 where !cafe.waitForExistence(timeout: 2) { app.swipeUp() }
        XCTAssertTrue(cafe.exists)
    }

    func testEditingAPostKeepsItsPhotoAndSavesAParagraphDescription() throws {
        let app = launch()
        search("heron", in: app)
        // The fixture answers updates with another URL, so earlier runs leave rows it can't fetch.
        let original = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "A heron on the river, ")).matching(NSPredicate(format: "NOT label CONTAINS %@", "dawn")).firstMatch
        XCTAssertTrue(original.waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        original.tap()
        let photo = app.buttons["photo.1"]
        XCTAssertTrue(photo.waitForExistence(timeout: 10), "The published photo should stay in the composer")
        XCTAssertTrue(photo.label.contains("A heron on the river"), photo.label)
        XCTAssertTrue(app.buttons["Photo Library"].exists, "A published note can take more photos")
        photo.tap()
        let text = app.textViews["description.text"].waitForExistence(timeout: 3) ? app.textViews["description.text"] : app.textFields["description.text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        let stamp = Int(Date().timeIntervalSince1970)
        text.typeText(", standing still.\nShot at dawn \(stamp).")
        app.buttons["description.save"].tap()
        XCTAssertTrue(photo.waitForExistence(timeout: 5))
        app.buttons["publish"].tap()
        // The composer closes once the server accepts the update.
        let closed = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["publish"])
        wait(for: [closed], timeout: 60)
        let log = try String(contentsOfFile: "/private/tmp/otso-fixture-requests.jsonl", encoding: .utf8)
        let request = try XCTUnwrap(log.split(separator: "\n").last { $0.contains("dawn \(stamp)") }, "Is scripts/fixture_server.py running?")
        XCTAssertTrue(request.contains(#"\"replace\":{\"photo\":[{"#), String(request))
        XCTAssertTrue(request.contains("A heron on the river, standing still.\\\\nShot at dawn"), String(request))
    }

    func testPhotosAddedWhileEditingCanBeDraggedIntoPlace() throws {
        let app = launch()
        search("heron", in: app)
        let original = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "A heron on the river, ")).matching(NSPredicate(format: "NOT label CONTAINS %@", "dawn")).firstMatch
        XCTAssertTrue(original.waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        original.tap()
        XCTAssertTrue(app.buttons["photo.1"].waitForExistence(timeout: 10))
        app.buttons["Photo Library"].tap()
        // The system picker lists the simulator's sample photos.
        let sample = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        XCTAssertTrue(sample.waitForExistence(timeout: 10))
        sample.tap()
        app.buttons["Done"].tap()
        let second = app.buttons["photo.2"]
        XCTAssertTrue(second.waitForExistence(timeout: 10))
        XCTAssertFalse(second.label.contains("heron"), second.label)
        second.press(forDuration: 0.8, thenDragTo: app.buttons["photo.1"])
        let moved = expectation(for: NSPredicate(format: "label CONTAINS %@", "heron"), evaluatedWith: app.buttons["photo.2"])
        wait(for: [moved], timeout: 5)
        XCTAssertFalse(app.buttons["photo.1"].label.contains("heron"), app.buttons["photo.1"].label)
        // Removing the added photo puts the post back as fetched, so closing leaves no draft.
        app.buttons["Remove Photo 1"].tap()
        XCTAssertFalse(app.buttons["photo.2"].waitForExistence(timeout: 2))
        app.buttons["close"].firstMatch.tap()
    }

    func testHiddenPostTypesLeaveTheListAndMenu() {
        let app = launch()
        setting("Like", in: app, postType: true, on: false)
        app.buttons["compose"].press(forDuration: 1)
        XCTAssertTrue(app.buttons["More"].waitForExistence(timeout: 5)); app.buttons["More"].tap()
        XCTAssertTrue(app.buttons["Repost"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Like"].exists)
        app.buttons["Repost"].tap()
        XCTAssertTrue(app.buttons["close"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["close"].firstMatch.tap()
        search("example.com/article", in: app)
        // The empty search state repeats the query, so look for the row's own label.
        let likeRow = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "https://example.com/article")).firstMatch
        XCTAssertFalse(likeRow.waitForExistence(timeout: 3))
        app.terminate()
        let again = launch()
        setting("Like", in: again, postType: true, on: true)
        search("example.com/article", in: again)
        XCTAssertTrue(row("example.com/article", in: again).waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
    }

    func testMarkdownSettingMarksPosts() throws {
        let text = "Markdown *check* \(Int(Date().timeIntervalSince1970))"
        let app = launch()
        format("Markdown", in: app)
        defer { app.terminate(); let again = launch(); format("Plain Text", in: again) }
        compose("Note", in: app)
        let field = content(in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText(text)
        app.buttons["publish"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        search("Markdown check", in: app)
        XCTAssertTrue(row("Markdown check", in: app).waitForExistence(timeout: 5))
        let log = try String(contentsOfFile: "/private/tmp/otso-fixture-requests.jsonl", encoding: .utf8)
        let request = try XCTUnwrap(log.split(separator: "\n").last { $0.contains("Markdown *check*") })
        XCTAssertTrue(request.contains("p3k-content-type") && request.contains("markdown"), String(request))
    }

    func testSyncIsOptInAndTurningItOffClearsPosts() {
        let app = launch(["--sync-off"])
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        let toggle = app.switches["settings.sync"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.switches.firstMatch.tap()
        // The footer counts the posts kept on the device once the download finishes.
        let summary = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND NOT label CONTAINS %@", "posts on this iPhone · Updated", "Syncing")).firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 15), "Is scripts/fixture_server.py running?")
        XCTAssertFalse(summary.label.hasPrefix("0 "), summary.label)
        toggle.switches.firstMatch.tap()
        let delete = app.buttons["Delete Posts from iPhone"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        XCTAssertEqual(toggle.value as? String, "0")
        app.buttons["Done"].tap()
        search("Trying the new", in: app)
        XCTAssertFalse(row("Trying the new café", in: app).waitForExistence(timeout: 3))
    }

    func testSettingsOpensAndCloses() {
        let app = launch()
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        XCTAssertTrue(app.buttons["settings.github"].waitForExistence(timeout: 5))
        // Sign Out is at the bottom, below the fold on smaller screens.
        let signOut = app.buttons["signout"]
        for _ in 0..<3 where !signOut.isHittable { app.swipeUp() }
        XCTAssertTrue(signOut.waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5))
    }

    /// Links to a post with `[[`, mentions with `@`, and tags as pills in Details. Screenshots are test attachments.
    func testLinksMentionsAndTagsAreSuggested() {
        func capture(_ app: XCUIApplication, _ name: String) {
            sleep(1)
            let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
        var app = launch(["--follows-fixture"] + route("article"))
        let editor = app.textViews["article.content"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        // The posts load from the fixture server.
        sleep(3)
        editor.tap()
        editor.typeText("More in [[mic")
        let post = app.buttons.matching(identifier: "suggestion").firstMatch
        XCTAssertTrue(post.waitForExistence(timeout: 5)); capture(app, "link-suggestions")
        post.tap()
        let linked = "More in [Notes on Micropub](http://localhost:8765/posts/notes)"
        XCTAssertEqual(editor.value as? String, linked)
        editor.typeText(" and [[party]]")
        XCTAssertEqual(editor.value as? String, linked + " and [Party](http://localhost:8765/posts/party)"); capture(app, "linked")
        editor.typeText(" with @ro")
        let person = app.buttons.matching(identifier: "suggestion").element(boundBy: 1)
        XCTAssertTrue(person.waitForExistence(timeout: 5)); capture(app, "mention-suggestions")
        person.tap()
        XCTAssertEqual(editor.value as? String, linked + " and [Party](http://localhost:8765/posts/party) with @robyn@social.example ")
        app.terminate()

        app = launch(route("note", ["text": "Tagged \(Int(Date().timeIntervalSince1970))"]))
        XCTAssertTrue(app.buttons["details"].waitForExistence(timeout: 5)); app.buttons["details"].tap()
        let field = app.textFields["details.tags"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText("garden,fo"); capture(app, "details-tags")
        XCTAssertTrue(app.buttons["Remove garden"].exists)
        // A form reports a lone pill as wide as its row, so tap the word on it, as a finger would.
        app.buttons["Add food"].staticTexts["food"].tap()
        XCTAssertTrue(app.buttons["Remove food"].waitForExistence(timeout: 3))
        // A tag still in the field counts too. The keyboard has a Done key as well, so name the bar's button.
        field.tap(); field.typeText("mist")
        app.navigationBars["Details"].buttons["Done"].tap(); capture(app, "tag-pills")
        for tag in ["garden", "food", "mist"] { XCTAssertTrue(app.buttons[tag].waitForExistence(timeout: 3), tag) }
    }

    /// Articles are written in Markdown, styled in place, and typing keeps the cursor where it is.
    func testMarkdownArticleStylesAsYouType() throws {
        let app = launch(route("article"))
        let editor = app.textViews["article.content"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()
        let typed = "## Heading\nSome **bold** and *italic* and a [link](https://example.com)\n> quote\n- item\n"
        // Return continues a quote or a list, and a second one ends it.
        editor.typeText(typed.replacingOccurrences(of: "> quote\n- item\n", with: "> quote\n\n- item\n\n"))
        XCTAssertEqual(editor.value as? String, typed, "Typing should land in order, without the cursor jumping")

        // With nothing selected, each button leaves the cursor between its marks, so italic nests inside the bold.
        app.buttons["Bold"].tap(); editor.typeText("strong")
        app.buttons["Italic"].tap(); editor.typeText("soft")
        app.buttons["Heading"].tap()
        XCTAssertEqual(editor.value as? String, typed + "## **strong*soft***")
        app.buttons["Heading"].tap()
        XCTAssertEqual(editor.value as? String, typed + "**strong*soft***")

        editor.typeText(" ")
        app.buttons["Link"].tap()
        let field = app.alerts["Link"].textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        field.typeText("quill.example")
        tap("Add", in: app.alerts["Link"], of: app)
        editor.typeText("site")
        // The link goes where the cursor was, still inside the marks, with its label at the cursor.
        XCTAssertEqual(editor.value as? String, typed + "**strong*soft [site](https://quill.example/)***")

        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "markdown-editor"
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// An article reads as the post will: pictures drawn, syntax hidden until the caret is in it, and margins kept.
    func testArticleShowsItsFormatting() throws {
        let text = """
        Some **bold** words, *soft* ones and <em>HTML</em> ones, with a [link](https://example.com).

        <figure class="align-right narrow"><img src="http://localhost:8765/photo.jpg" alt="The app's icon"><figcaption>A caption with <em>emphasis</em></figcaption></figure>

        ## A heading

        - One item that is long enough to run on to a second line on a phone
        - Another

        > Something somebody said once, at some length, about writing

        ---

        ```
        let code = 1
        ```

        The end, after the picture.
        """
        let app = launch(route("article", ["text": text]))
        let editor = app.textViews["article.content"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        let window = app.windows.firstMatch.frame
        let title = app.descendants(matching: .any)["composer.title"].firstMatch
        XCTAssertGreaterThanOrEqual(title.frame.minX, 16, "The title keeps its margin")
        XCTAssertLessThanOrEqual(editor.frame.width, window.width + 1, "The editor is no wider than the screen")
        for name in ["Bold", "details"] {
            let button = app.buttons[name].firstMatch
            XCTAssertGreaterThanOrEqual(button.frame.minX, 16)
            XCTAssertLessThanOrEqual(button.frame.maxX, window.width - 16)
        }
        sleep(2)
        keep(app, "article-rendered")

        // A tap among the bold words shows their marks; the text itself never changes.
        editor.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 85, dy: 20)).tap()
        sleep(1)
        keep(app, "article-caret-in-bold")
        XCTAssertEqual(editor.value as? String, text)
    }

    /// A tap on a picture opens its menu, and a new description changes nothing else in the text.
    func testPictureMenuEditsItsDescription() throws {
        let text = """
        Before.

        <figure class="align-right"><img src="http://localhost:8765/photo.jpg" alt="Old words"><figcaption>A caption</figcaption></figure>

        After.
        """
        let app = launch(route("article", ["text": text]))
        let editor = app.textViews["article.content"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        let picture = app.buttons["figure"].firstMatch
        XCTAssertTrue(picture.waitForExistence(timeout: 5))
        sleep(2)
        picture.tap()
        XCTAssertTrue(app.buttons["Edit Description"].waitForExistence(timeout: 3))
        for name in ["Edit Caption", "Placement", "Edit as Text", "Remove"] { XCTAssertTrue(app.buttons[name].exists, name) }
        keep(app, "picture-menu")
        app.buttons["Edit Description"].tap()
        let alert = app.alerts["Description"], field = alert.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 3))
        field.typeText(" and new")
        tap("Save", in: alert, of: app)
        XCTAssertEqual(editor.value as? String, text.replacingOccurrences(of: "Old words", with: "Old words and new"))
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Drafts on GitHub starts off, with a way to sign in.
    func testGitHubDraftsStartsSignedOut() {
        let app = launch()
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        let github = app.buttons["settings.github"]
        XCTAssertTrue(github.waitForExistence(timeout: 5))
        github.tap()
        XCTAssertTrue(app.buttons["github.token"].waitForExistence(timeout: 5))
        app.buttons["github.token"].tap()
        XCTAssertTrue(app.secureTextFields["github.tokenfield"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
    }

    /// When GitHub turns the sign-in away, Settings says so and offers to sign in again without signing out.
    func testGitHubOffersSignInAgainWhenRejected() {
        let app = launch(["--github-expired-fixture"])
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        let github = app.buttons["settings.github"]
        XCTAssertTrue(github.waitForExistence(timeout: 5))
        XCTAssertTrue(github.label.contains("Sign In Again"))
        github.tap()
        XCTAssertTrue(app.buttons["github.tokenagain"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["github.repository"].exists)
        app.buttons["github.tokenagain"].tap()
        XCTAssertTrue(app.secureTextFields["github.tokenfield"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
    }

    func testShareExtensionSavesURLDraft() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.terminate()
        safari.open(URL(string: "http://localhost:8765/posts/test")!)
        let share = safari.buttons["Share"].firstMatch
        if !share.waitForExistence(timeout: 3) { safari.buttons["More"].firstMatch.tap() }
        XCTAssertTrue(share.waitForExistence(timeout: 5)); share.tap()
        let otso = safari.cells["Otso"].firstMatch
        if !otso.waitForExistence(timeout: 2) {
            let more = safari.cells["More"].firstMatch
            if more.exists { more.tap() }
        }
        XCTAssertTrue(otso.waitForExistence(timeout: 5)); otso.tap()
        let save = safari.buttons["Save"].firstMatch
        let post = safari.buttons["Post"].firstMatch
        let action = save.waitForExistence(timeout: 3) ? save : post
        XCTAssertTrue(action.waitForExistence(timeout: 3)); action.tap()
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: action)
        XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 10), .completed)
        let app = launch()
        XCTAssertTrue(row("localhost:8765/posts/test", in: app).waitForExistence(timeout: 5))
    }

    /// README screenshots. Run on a fresh install with the fixture server up; images are test attachments.
    func testScreenshots() {
        func capture(_ app: XCUIApplication, _ name: String) {
            sleep(1)
            let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
        var app = launch(route("note", ["text": "Planted the first tomatoes of the year."]))
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5)); app.buttons["publish"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 15)); app.terminate()
        for (kind, items) in [("bookmark", ["url": "https://indieweb.org/Micropub"]), ("note", ["text": "Notes on the new garden beds"])] {
            app = launch(route(kind, items))
            XCTAssertTrue(app.buttons["close"].waitForExistence(timeout: 5)); app.buttons["close"].tap()
            XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5)); app.terminate()
        }
        app = launch()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5)); capture(app, "home-light")
        compose("Note", in: app)
        XCTAssertTrue(content(in: app).waitForExistence(timeout: 5)); XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture(app, "composer-light"); app.terminate()
        app = launch(["--dark"])
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 5)); capture(app, "home-dark"); app.terminate()
        app = launch(fixture: false)
        if app.buttons["welcome.vault"].waitForExistence(timeout: 5) {
            capture(app, "welcome-light")
            app.buttons["welcome.publish"].tap()
            if app.textFields["login.site"].waitForExistence(timeout: 5) { capture(app, "sign-in-light") }
        }
        app.terminate()
    }

    /// Opt-in only: posts one real note to the signed-in site. Never retry after an ambiguous result.
    func testAuthorizedLiveNotePublication() throws {
        guard ProcessInfo.processInfo.environment["OTSO_LIVE_TEST"] == "1" else { throw XCTSkip("Posts to a real site. Set OTSO_LIVE_TEST=1 to allow one test post.") }
        let app = launch(route("note", ["text": "Test post from Otso for iOS."]), fixture: false)
        XCTAssertTrue(app.buttons["publish"].waitForExistence(timeout: 5))
        app.buttons["publish"].tap()
        XCTAssertTrue(app.buttons["compose"].waitForExistence(timeout: 60) && !app.buttons["publish"].exists, "Do not retry: check the site and the kept draft first.")
        let screenshot = XCTAttachment(screenshot: app.screenshot()); screenshot.name = "Live post"; screenshot.lifetime = .keepAlways; add(screenshot)
    }
}

extension OtsoUITests {
    /// Switches tabs: in the tab bar on iPhone, in the sidebar on iPad.
    func openTab(_ name: String, in app: XCUIApplication) {
        let tab = app.tabBars.buttons[name]
        if tab.waitForExistence(timeout: 5) { tab.tap() } else { app.buttons[name].firstMatch.tap() }
    }

    /// Needs `python3 scripts/fixture_server.py`, which also serves a made-up Otso archive.
    func testArchiveSearchesAndListsSources() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        openTab("Vault", in: app)
        let sources = app.buttons["archive.sources"]
        XCTAssertTrue(sources.waitForExistence(timeout: 5))
        sources.tap()
        guard app.staticTexts["Safari"].waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the archive test.") }
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Full Disk Access")).firstMatch.exists)
        // Safari's failed sync puts it under Needs Attention; Notes sits in its group.
        XCTAssertTrue(app.staticTexts["Needs Attention"].exists)
        XCTAssertTrue(app.staticTexts["Notes"].exists)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        // iOS 18 and later have a Search tab; on iOS 17 the Vault keeps its own field.
        if #available(iOS 18.0, *) { openTab("Search", in: app) }
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText("dough")
        let result = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Bread hydration")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 8))
        result.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Sample entry")).firstMatch.waitForExistence(timeout: 5))
        // The photo from the same day is listed under Around the Same Time.
        XCTAssertTrue(row("Prospect Park", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["entry.day"].exists)
    }

    func testSearchChipsTimelineAndDays() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        if #available(iOS 18.0, *) { openTab("Search", in: app) } else { openTab("Vault", in: app) }
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap(); field.typeText("dough")
        let safari = app.buttons["search.chip.safari"]
        guard safari.waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the search test.") }
        XCTAssertTrue(app.descendants(matching: .any)["search.timeline"].waitForExistence(timeout: 5))
        XCTAssertTrue(row("Sourdough starter", in: app).exists)
        safari.tap()
        XCTAssertTrue(row("Bread hydration", in: app).waitForExistence(timeout: 5))
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: row("Sourdough starter", in: app))
        waitForExpectations(timeout: 5)
        app.buttons["search.chip.all"].tap()
        XCTAssertTrue(row("Sourdough starter", in: app).waitForExistence(timeout: 5))
    }

    func testVaultHomeShowsTodayAndStepsThroughDays() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        openTab("Vault", in: app)
        let today = app.buttons["vault.today"]
        guard today.waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the Vault home test.") }
        // Yesterday's records are listed under Today's tiles and On This Day.
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Analog Notebooks")).firstMatch.waitForExistence(timeout: 5))
        today.tap()
        let previous = app.buttons["day.previous"], next = app.buttons["day.next"]
        XCTAssertTrue(previous.waitForExistence(timeout: 5))
        XCTAssertFalse(next.isEnabled, "There is no day after today")
        XCTAssertTrue(row("Starter feeding schedule", in: app).waitForExistence(timeout: 5))
        previous.tap()
        expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: next)
        waitForExpectations(timeout: 5)
    }

    func testCaptureFromArchive() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        openTab("Vault", in: app)
        let capture = app.buttons["archive.capture"]
        guard capture.waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the capture test.") }
        capture.tap()
        let text = app.textViews["capture.text"].exists ? app.textViews["capture.text"] : app.textFields["capture.text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.tap(); text.typeText("Try 75% hydration next time")
        app.buttons["capture.save"].tap()
        XCTAssertTrue(capture.waitForExistence(timeout: 8), "The sheet closes after saving")
        XCTAssertFalse(app.buttons["capture.save"].exists)
    }

    func testSyncNowAndScheduleFromSources() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        openTab("Vault", in: app)
        let sources = app.buttons["archive.sources"]
        XCTAssertTrue(sources.waitForExistence(timeout: 5))
        sources.tap()
        let now = app.buttons["sync.now"]
        guard now.waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the sync test.") }
        now.tap()
        let finished = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "41 new")).firstMatch
        XCTAssertTrue(finished.waitForExistence(timeout: 15), "The sync finishes and shows its last line")
        let schedule = app.buttons["sync.schedule"]
        XCTAssertTrue(schedule.exists)
        XCTAssertTrue(schedule.label.contains("Every Hour"))
        schedule.tap()
        app.buttons["Every 30 Minutes"].tap()
        XCTAssertTrue(app.buttons["sync.schedule"].waitForExistence(timeout: 5))
        let changed = NSPredicate(format: "label CONTAINS %@", "Every 30 Minutes")
        expectation(for: changed, evaluatedWith: app.buttons["sync.schedule"])
        waitForExpectations(timeout: 8)
    }

    func testCaptureOffersPhotoAndVoice() throws {
        let app = XCUIApplication()
        app.launchArguments = ["--fixture", "--otso-fixture"]
        app.launch()
        openTab("Vault", in: app)
        let capture = app.buttons["archive.capture"]
        guard capture.waitForExistence(timeout: 8) else { throw XCTSkip("Start scripts/fixture_server.py for the capture test.") }
        capture.tap()
        XCTAssertTrue(app.buttons["capture.photo"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["capture.voice"].exists)
    }
}

