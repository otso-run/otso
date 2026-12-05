#include "payload.h"
#include "social.h"
#include <QJsonArray>
#include <QTemporaryDir>
#include <QtTest>

// Mirrors OtsoKit's CoreTests so both apps send the same requests.
class PayloadTest : public QObject {
    Q_OBJECT
    static QJsonObject props(const Draft &d, const Preferences &p = Preferences()) {
        QString err;
        const QJsonObject body = Payload::create(d, p, std::nullopt, &err);
        return body["properties"].toObject();
    }
private slots:
    void privateVisibilityCannotSyndicate() {
        Draft d(PostKind::Note);
        d.content = "Private words"; d.visibility = "private"; d.syndication = {"https://social.example/"};
        const QJsonObject p = props(d);
        QVERIFY(!p.contains("mp-syndicate-to"));
        QCOMPARE(p["visibility"].toArray(), QJsonArray{"private"});
    }
    void bookmarkSendsTitleSummaryNoteAndTags() {
        Draft d(PostKind::Bookmark);
        d.target = "https://example.com/article"; d.title = "An Article"; d.fields["summary"] = "What the page says.";
        d.content = "Why I saved it."; d.tags = "reading, web";
        const QJsonObject p = props(d);
        QCOMPARE(p["bookmark-of"].toArray(), QJsonArray{"https://example.com/article"});
        QCOMPARE(p["name"].toArray(), QJsonArray{"An Article"});
        QCOMPARE(p["summary"].toArray(), QJsonArray{"What the page says."});
        QCOMPARE(p["content"].toArray(), QJsonArray{"Why I saved it."});
        QCOMPARE(p["category"].toArray(), (QJsonArray{"reading", "web"}));
    }
    void workoutUsesSeconds() {
        Draft d(PostKind::Exercise);
        d.fields = {{"activity", "running"}, {"minutes", "25"}, {"heartrate", "132"}};
        const QJsonObject w = props(d)["workout"].toArray()[0].toObject()["properties"].toObject();
        QCOMPARE(w["duration"].toArray()[0].toObject()["properties"].toObject()["num"].toArray()[0].toDouble(), 1500.0);
    }
    void reviewIsHReview() {
        Draft d(PostKind::Review);
        d.fields = {{"item-name", "Book"}, {"item-url", "https://example.com/book"}, {"rating", "4"}};
        QString err;
        const QJsonObject body = Payload::create(d, {}, std::nullopt, &err);
        QCOMPARE(body["type"].toArray(), QJsonArray{"h-review"});
        QCOMPARE(body["properties"].toObject()["item"].toArray()[0].toObject()["type"].toArray(), QJsonArray{"h-product"});
    }
    void blankAndMalformedTargetsAreRejected() {
        QString err;
        QVERIFY(Payload::create(Draft(PostKind::Note), {}, std::nullopt, &err).isEmpty());
        QCOMPARE(err, QString("Write something before publishing."));
        Draft d(PostKind::Like); d.target = "javascript:alert(1)";
        QVERIFY(Payload::create(d, {}, std::nullopt, &err).isEmpty());
    }
    void rsvpAndSlugField() {
        Draft d(PostKind::Reply); d.content = "See you"; d.target = "https://example.com/event"; d.fields["rsvp"] = "yes"; d.slug = "party";
        Preferences prefs; prefs.slugField = "slug";
        const QJsonObject p = props(d, prefs);
        QCOMPARE(p["rsvp"].toArray(), QJsonArray{"yes"});
        QCOMPARE(p["slug"].toArray(), QJsonArray{"party"});
    }
    void everyKindProducesExpectedVocabulary() {
        const QMap<PostKind, QString> expected{{PostKind::Note, "content"}, {PostKind::Photo, "photo"}, {PostKind::Reply, "in-reply-to"},
            {PostKind::Article, "content"}, {PostKind::Bookmark, "bookmark-of"}, {PostKind::Like, "like-of"}, {PostKind::Repost, "repost-of"},
            {PostKind::Event, "start"}, {PostKind::Review, "item"}, {PostKind::Itinerary, "itinerary"}, {PostKind::Code, "p3k-content-type"},
            {PostKind::Weight, "weight"}, {PostKind::Exercise, "workout"}};
        for (PostKind k : Kind::all()) {
            Draft d(k); d.content = "Test content"; d.title = "Test title"; d.target = "https://example.com/post";
            d.fields = {{"photo-url", "https://example.com/photo.jpg"}, {"start", "2030-01-01T12:00:00Z"}, {"item-name", "A book"},
                        {"item-url", "https://example.com/book"}, {"rating", "5"}, {"weight", "140"}, {"activity", "running"}, {"minutes", "20"}};
            Leg l; l.origin = "JFK"; l.destination = "LHR"; l.departure = "2030-01-01T12:00:00Z"; l.arrival = "2030-01-01T20:00:00Z";
            d.legs = {l};
            QVERIFY2(props(d).contains(expected[k]), qPrintable(Kind::key(k)));
        }
    }
    void markdownIsMarked() {
        Draft d(PostKind::Note); d.content = "*hi*"; d.setFormat(ContentFormat::Markdown);
        QCOMPARE(props(d)["p3k-content-type"].toArray(), QJsonArray{"text/markdown"});
    }
    void drawingInArticleIsInlinedWithoutMediaEndpoint() {
        QTemporaryDir dir;
        QFile f(dir.filePath("d.png")); QVERIFY(f.open(QIODevice::WriteOnly)); f.write("\x01"); f.close();
        Draft d(PostKind::Article); d.title = "Story"; d.content = "Text"; d.setFormat(ContentFormat::Markdown);
        d.attachments << Attachment::make(f.fileName(), "image/png", "A sketch");
        const QString text = props(d)["content"].toArray()[0].toString();
        QVERIFY(text.contains("![A sketch](data:image/png;base64,AQ==)"));
    }
    void picturesPlacedInTheTextStayWhereTheyAre() {
        Draft d(PostKind::Article); d.title = "Story"; d.setFormat(ContentFormat::Markdown);
        Attachment a = Attachment::make("/tmp/none.png", "image/png"); a.remoteUrl = QUrl("https://example.com/a.png");
        Attachment b = Attachment::make("/tmp/none2.png", "image/png"); b.remoteUrl = QUrl("https://example.com/b.png");
        d.attachments << a << b;
        d.fields["inline"] = Payload::keyOf(a) + " " + Payload::keyOf(b);   // b was placed and then deleted from the text
        d.content = "Before\n\n![A cart](" + Payload::AttachmentRef + Payload::keyOf(a) + ")\n\nAfter";
        const QJsonObject p = props(d);
        QCOMPARE(p["content"].toArray()[0].toString(), QString("Before\n\n![A cart](https://example.com/a.png)\n\nAfter"));
        QVERIFY(!p.contains("photo"));
        QVERIFY(!p.contains("featured"));
    }
    void mainAndSocialPicturesAreMetadata() {
        Draft d(PostKind::Article); d.title = "Story"; d.setFormat(ContentFormat::Markdown);
        Attachment a = Attachment::make("/tmp/none.png", "image/png"); a.remoteUrl = QUrl("https://example.com/a.png");
        d.attachments << a;
        d.fields["inline"] = a.id;
        d.content = "![A cart](" + Payload::AttachmentRef + Payload::keyOf(a) + ")\n\n![](https://example.com/old.jpg)";
        d.fields["featured"] = Payload::keyOf(a);
        d.fields["social-photos"] = "https://example.com/old.jpg\n" + Payload::keyOf(a);
        const QJsonObject p = props(d);
        QCOMPARE(p["featured"].toArray(), QJsonArray{"https://example.com/a.png"});
        const QJsonArray photos = p["photo"].toArray();
        QCOMPARE(photos.size(), 2);
        QCOMPARE(photos[0].toString(), QString("https://example.com/old.jpg"));
        QCOMPARE(photos[1].toObject()["alt"].toString(), QString("A cart"));
    }
    void mainPhotoComesFirst() {
        Draft d(PostKind::Photo);
        Attachment a = Attachment::make("/tmp/a.png", "image/png"); a.remoteUrl = QUrl("https://example.com/a.png");
        Attachment b = Attachment::make("/tmp/b.png", "image/png"); b.remoteUrl = QUrl("https://example.com/b.png");
        d.attachments << a << b;
        d.fields["featured"] = b.id;
        const QJsonArray photos = props(d)["photo"].toArray();
        QCOMPARE(photos[0].toString(), QString("https://example.com/b.png"));
        QCOMPARE(photos.size(), 2);
    }
    void updateSendsOnlyChanges() {
        Draft d(PostKind::Note);
        d.editUrl = QUrl("https://example.com/posts/1");
        d.content = "Old"; d.tags = "a";
        d.original = Payload::editableValues(d);
        d.content = "New"; d.tags = "";
        QString err;
        const QJsonObject body = Payload::update(d, {}, &err);
        QCOMPARE(body["action"].toString(), QString("update"));
        QCOMPARE(body["replace"].toObject()["content"].toArray(), QJsonArray{"New"});
        QCOMPARE(body["delete"].toArray(), QJsonArray{"category"});
        QVERIFY(!body["replace"].toObject().contains("name"));
        d.original = Payload::editableValues(d);
        QVERIFY(Payload::update(d, {}, &err).isEmpty());
        QCOMPARE(err, QString("Nothing has changed."));
    }
    void choosingTheMainPictureOfAPublishedArticleUpdatesIt() {
        Draft d(PostKind::Article);
        d.editUrl = QUrl("https://example.com/posts/2");
        d.title = "Cart"; d.content = "Text\n\n![A cart](https://example.com/cart.png)";
        d.original = Payload::editableValues(d);
        d.fields["featured"] = "https://example.com/cart.png";
        d.fields["social-photos"] = "https://example.com/cart.png";
        QString err;
        const QJsonObject r = Payload::update(d, {}, &err)["replace"].toObject();
        QCOMPARE(r["featured"].toArray(), QJsonArray{"https://example.com/cart.png"});
        QCOMPARE(r["photo"].toArray()[0].toObject()["alt"].toString(), QString("A cart"));
        QVERIFY(!r.contains("content"));
    }
    void socialCopyBecomesThreadProperty() {
        ThreadSupport t; t.linkPlaceholder = "{link}";
        Draft d(PostKind::Note); d.content = "Hello"; d.syndication = {"https://bsky.app/profile/example.com"};
        SocialCopy c; c.shared = {"One", "Two"}; d.socialCopy = c;
        QString err;
        const QJsonObject p = Payload::create(d, {}, t, &err)["properties"].toObject();
        QCOMPARE(p["syndication-thread"].toArray(), (QJsonArray{"One", "Two\n\n{link}"}));
        // A blank post (added, then left empty) is left out instead of blocking the send.
        c.shared = {"One", "", "Three", " "}; d.socialCopy = c;
        const QJsonObject q = Payload::create(d, {}, t, &err)["properties"].toObject();
        QCOMPARE(q["syndication-thread"].toArray(), (QJsonArray{"One", "Three\n\n{link}"}));
        QVERIFY(Social::problem(c, {"https://bsky.app/profile/example.com"}, t).isEmpty());
    }
    void socialCounting() {
        QCOMPARE(Social::count("Hi https://example.com/a/very/long/path/indeed/yes", SocialService::Mastodon), 3 + 23);
        QCOMPARE(Social::count("@alice@social.example hi", SocialService::Mastodon), QString("@alice hi").size());
        QCOMPARE(Social::count(QString::fromUtf8("👍🏽"), SocialService::Bluesky), 1);
        const QString text = QString("word ").repeated(200);
        const QStringList posts = Social::split(text, [](const QString &p) { return Social::count(p, SocialService::Bluesky) <= 300; }, "{link}");
        QVERIFY(posts.size() >= 4);
        for (const QString &p : posts) QVERIFY(p.size() <= 300);
        QVERIFY(posts.last().size() + 8 <= 300);
    }
    void formEncodingFlattens() {
        Draft d(PostKind::Note); d.content = "Hi"; d.tags = "a, b";
        QString err;
        const auto pairs = Payload::formPairs(d, Payload::create(d, {}, std::nullopt, &err));
        QVERIFY(pairs.contains(std::make_pair(QString("h"), QString("entry"))));
        QVERIFY(pairs.contains(std::make_pair(QString("category[]"), QString("a"))));
        QVERIFY(pairs.contains(std::make_pair(QString("content"), QString("Hi"))));
    }
    void validationMessages() {
        Draft e(PostKind::Event); e.title = "Party"; e.fields["start"] = "2026-12-01T19:00"; // no zone
        QVERIFY(!Payload::validate(e).isEmpty() || !Dates::isZoned(e.fields["start"]));
        Draft n(PostKind::Note); n.content = "x"; n.published = "2026-12-01 10:00";
        QCOMPARE(Payload::validate(n), QString("Enter a publication date with a time zone."));
        n.published = "2026-12-01T10:00:00-05:00";
        QCOMPARE(Payload::validate(n), QString());
    }
    void draftRoundTrip() {
        Draft d(PostKind::Itinerary); d.title = "Trip"; Leg l; l.origin = "JFK"; d.legs = {l};
        SocialCopy c; c.separate = true; c.targets["x"] = {"a"}; d.socialCopy = c;
        d.original = QMap<QString, QString>{{"name", "Trip"}};
        const Draft back = Draft::fromJson(d.toJson());
        QCOMPARE(back.id, d.id); QCOMPARE(back.legs[0].origin, QString("JFK"));
        QVERIFY(back.socialCopy && back.socialCopy->targets["x"] == QStringList{"a"});
        QCOMPARE(back.original->value("name"), QString("Trip"));
    }
    void blankDraftsAreNotKept() {
        Draft d(PostKind::Review); prepareDraft(d, PostKind::Review);
        QVERIFY(d.isBlank());
        d.content = " x ";
        QVERIFY(!d.isBlank());
    }
};
QTEST_MAIN(PayloadTest)
#include "payload_test.moc"
