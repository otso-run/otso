#include "post.h"
#include "net.h"
#include <QJsonDocument>
#include <QtTest>

// moc reads "https:// inside a raw string as the start of a comment, so URLs in these fixtures are written as :\/\/ (valid JSON) or split.
class PostTest : public QObject {
    Q_OBJECT
private slots:
    void readsMf2AndDiscoversKinds() {
        const auto obj = [](const char *json) { return QJsonDocument::fromJson(json).object(); };
        auto p = Post::fromMf2(obj(R"({"type":["h-entry"],"properties":{"url":["https:\/\/example.com/a"],"name":["Notes"],"content":[{"html":"<p>Body</p>"}],"published":["2026-11-13T09:00:00Z"]}})"));
        QVERIFY(p); QCOMPARE(p->kind, PostKind::Article); QCOMPARE(p->text, QString("Body"));
        p = Post::fromMf2(obj(R"({"type":["h-entry"],"properties":{"url":["https:\/\/example.com/b"],"like-of":["https:\/\/example.com/x"]}})"));
        QCOMPARE(p->kind, PostKind::Like); QCOMPARE(p->target, QString("https:\/\/example.com/x"));
        p = Post::fromMf2(obj(R"({"type":["h-event"],"properties":{"url":["https:\/\/example.com/c"],"name":["Party"]}})"));
        QCOMPARE(p->kind, PostKind::Event);
        p = Post::fromMf2(obj(R"({"type":["h-entry"],"properties":{"url":["https:\/\/example.com/d"],"photo":[{"value":"/p.jpg","alt":"Heron"}]}})"));
        QCOMPARE(p->photo, QUrl("https://example.com/p.jpg")); QCOMPARE(p->displayTitle(), QString("Heron"));
    }
    void draftFromSourceKeepsMarkdownAndOriginal() {
        const QJsonObject src = QJsonDocument::fromJson(R"({"type":["h-entry"],"properties":{"content":["*hi*"],"p3k-content-type":["text/markdown"],"category":["a","b"]}})").object();
        QString err;
        auto d = MF2::draftFromSource(src, QUrl("https://example.com/p"), &err);
        QVERIFY(d);
        QCOMPARE(d->format(), ContentFormat::Markdown);
        QCOMPARE(d->tags, QString("a, b"));
        QCOMPARE(d->original->value("content"), QString("*hi*"));
        const QJsonObject event = QJsonDocument::fromJson(R"({"type":["h-event"],"properties":{"name":["x"]}})").object();
        QVERIFY(!MF2::draftFromSource(event, QUrl("https://example.com/e"), &err));
    }
    void feedsParse() {
        QUrl next;
        auto posts = Feed::parse(R"({"items":[{"url":"https:\/\/example.com/1","title":"T","content_html":"<p>Body</p>","date_published":"2026-01-01T00:00:00Z"}],"next_url":"https:\/\/example.com/feed?page=2"})", &next);
        QCOMPARE(posts.size(), 1); QCOMPARE(posts[0].kind, PostKind::Article); QCOMPARE(next, QUrl("https://example.com/feed?page=2"));
        posts = Feed::parse(R"(<rss><channel><item><link>https://example.com/r</link><description>&lt;p&gt;Hi&lt;/p&gt;</description><pubDate>Mon, 01 Dec 2026 10:00:00 +0000</pubDate></item></channel></rss>)");
        QCOMPARE(posts.size(), 1); QCOMPARE(posts[0].text, QString("Hi")); QVERIFY(posts[0].published.isValid());
        posts = Feed::parse("<feed xmlns=\"http:/" "/www.w3.org/2005/Atom\"><entry><title>A</title><link href=\"https:/" "/example.com/a\"/><content type=\"html\">&lt;p&gt;A then more&lt;/p&gt;</content></entry></feed>");
        QCOMPARE(posts.size(), 1); QCOMPARE(posts[0].url, QUrl("https://example.com/a"));
        const auto links = Feed::links(R"(<link rel="alternate" type="application/rss+xml" href="/rss"><link rel=alternate type="application/feed+json" href="/f.json">)", QUrl("https://example.com/"));
        QCOMPARE(links.first(), QUrl("https://example.com/f.json"));
    }
    void discoveryHeaderWins() {
        const auto links = Discovery::parse(R"(<link rel="micropub" href="/html-mp"><!-- <link rel=token_endpoint href=/x> -->)",
                                            R"(<https://example.com/header-mp>; rel="micropub", <https://example.com/auth>; rel="authorization_endpoint")",
                                            QUrl("https://example.com/"));
        QCOMPARE(links["micropub"], QUrl("https://example.com/header-mp"));
        QCOMPARE(links["authorization_endpoint"], QUrl("https://example.com/auth"));
        QVERIFY(!links.contains("token_endpoint"));
    }
    void libraryMergesNewestFirst() {
        Library lib;
        Post a; a.url = QUrl("https://example.com/a"); a.published = QDateTime::fromString("2026-01-01T00:00:00Z", Qt::ISODate);
        Post b; b.url = QUrl("https://example.com/b"); b.published = QDateTime::fromString("2026-02-01T00:00:00Z", Qt::ISODate);
        lib.replace({a}, "micropub", false, true);
        lib.replace({b}, "micropub", true, true);
        QCOMPARE(lib.posts.size(), 2); QCOMPARE(lib.posts[0].url, b.url);
        QCOMPARE(Library::fromJson(lib.toJson()).posts.size(), 2);
        a.text = "café on Atlantic";
        lib.upsert(a);
        QCOMPARE(lib.search("CAFÉ atlantic").size(), 1);
    }
    void unsyndicatedTargets() {
        Post p; p.url = QUrl("https://example.com/a"); p.syndication = {QUrl("https://bsky.app/profile/me/post/1")};
        SyndicationTarget bsky{"https://bsky.app/profile/me", "Bluesky", {}, {}}, masto{"https://social.example/@me", "Mastodon", {}, {}};
        const auto left = unsyndicated(p, {bsky, masto});
        QCOMPARE(left.size(), 1); QCOMPARE(left[0].name, QString("Mastodon"));
    }

    void highlightMarksEveryMatchAndEscapes() {
        QCOMPARE(Highlight::mark("Tea & tea <b>", {"tea"}), QString("<b><u>Tea</u></b> &amp; <b><u>tea</u></b> &lt;b&gt;"));
        // Overlapping terms become one marked run.
        QCOMPARE(Highlight::mark("bookshelf", {"book", "kshe"}), QString("<b><u>bookshe</u></b>lf"));
        QCOMPARE(Highlight::mark("nothing here", {"zzz"}), QString("nothing here"));
    }
    void excerptStartsNearTheFirstMatch() {
        const QString text = QString("word ").repeated(60) + "needle in the hay " + QString("more ").repeated(60);
        const QString e = Highlight::excerpt(text, {"needle"}, 100);
        QVERIFY(e.startsWith(QChar(0x2026)));
        QVERIFY(e.endsWith(QChar(0x2026)));
        QVERIFY(e.contains("needle"));
        QVERIFY(Highlight::excerpt("short text", {"absent"}).isEmpty());
        QCOMPARE(Highlight::excerpt("a needle\nhere", {"needle"}), QString("a needle here"));
    }
};
QTEST_MAIN(PostTest)
#include "post_test.moc"
