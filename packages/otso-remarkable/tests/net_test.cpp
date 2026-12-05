#include "fakesite.h"
#include "net.h"
#include <QSignalSpy>
#include <QtTest>

class NetTest : public QObject {
    Q_OBJECT
    FakeSite site;
    Http http;
private slots:
    void initTestCase() { qputenv("OTSO_ALLOW_LOCAL_HTTP", "1"); QVERIFY(site.start()); }
    void configuration() {
        MicropubClient c(&http, site.url("/micropub"), "fixture-token");
        bool done = false;
        c.configuration([&](std::optional<ServerConfig> config, QString err) {
            QVERIFY2(config, qPrintable(err));
            QCOMPARE(config->targets.size(), 2);
            QVERIFY(config->thread);
            QCOMPARE(config->thread->maxPosts, 5);
            QCOMPARE(Social::forTarget(config->targets[0]), SocialService::Bluesky);
            QCOMPARE(Social::forTarget(config->targets[1]), SocialService::Mastodon);
            done = true;
        });
        QTRY_VERIFY(done);
    }
    void wrongTokenIsAuthError() {
        MicropubClient c(&http, site.url("/micropub"), "nope");
        QString error;
        c.configuration([&](std::optional<ServerConfig>, QString err) { error = err; });
        QTRY_VERIFY(!error.isEmpty());
        QVERIFY(error.contains("401"));
        QVERIFY(!error.contains("nope"));
    }
    void createSendsJsonAndReadsLocation() {
        MicropubClient c(&http, site.url("/micropub"), "fixture-token");
        Draft d(PostKind::Note); d.content = "Hello from the tablet";
        QUrl url;
        c.create(d, {}, std::nullopt, false, [&](QUrl u, std::optional<OtsoError> e, const Response &) { QVERIFY(!e); url = u; });
        QTRY_VERIFY(!url.isEmpty());
        QVERIFY(url.toString().startsWith("https://example.com/posts/new-"));
        QCOMPARE(site.posts().last().contentType, QByteArray("application/json"));
        QVERIFY(site.posts().last().body.contains("Hello from the tablet"));
    }
    void serverReasonIsShown() {
        site.failStatus = 400; site.failBody = R"({"error":"invalid_request","error_description":"Too long"})";
        MicropubClient c(&http, site.url("/micropub"), "fixture-token");
        Draft d(PostKind::Note); d.content = "x";
        std::optional<OtsoError> error;
        c.create(d, {}, std::nullopt, false, [&](QUrl, std::optional<OtsoError> e, const Response &) { error = e; });
        QTRY_VERIFY(error.has_value());
        QCOMPARE(error->status, 400);
        QVERIFY(error->message.contains("Too long."));
        site.failStatus = 0;
    }
    void librarySyncPagesThroughSource() {
        MicropubClient c(&http, site.url("/micropub"), "fixture-token");
        std::optional<LibrarySync::Result> result;
        int pages = 0;
        // Small pages: the fixture serves 5 posts; ask through the client's default limit of 100 in one page.
        LibrarySync::fetch(&http, c, site.url("/"), {}, [&](const QList<Post> &) { ++pages; }, [&](LibrarySync::Result r) { result = r; });
        QTRY_VERIFY(result.has_value());
        QCOMPARE(result->source, QString("micropub"));
        QCOMPARE(result->posts.size(), 5);
        QVERIFY(result->finished);
        site.listing = false;
        result.reset();
        LibrarySync::fetch(&http, c, site.url("/"), {}, [](const QList<Post> &) {}, [&](LibrarySync::Result r) { result = r; });
        QTRY_VERIFY(result.has_value());
        QCOMPARE(result->source, QString("feed"));
        QCOMPARE(result->posts.size(), 1);
        site.listing = true;
    }
    void sourceOpensDraftForEditing() {
        MicropubClient c(&http, site.url("/micropub"), "fixture-token");
        std::optional<Draft> draft;
        c.source(QUrl("https://example.com/posts/1"), [&](std::optional<Draft> d, QString err) { QVERIFY2(d, qPrintable(err)); draft = d; });
        QTRY_VERIFY(draft.has_value());
        QCOMPARE(draft->content, QString("Post number 1"));
        QCOMPARE(draft->editUrl, QUrl("https://example.com/posts/1"));
    }
    void indieAuthFlow() {
        std::optional<SignInConfiguration> config;
        IndieAuth::discover(&http, site.url("/").toString(), [&](std::optional<SignInConfiguration> c, QString err) { QVERIFY2(c, qPrintable(err)); config = c; });
        QTRY_VERIFY(config.has_value());
        auto pending = IndieAuth::begin(*config, "https://www.otso.run/app/", "https://www.otso.run/app/remarkable/");
        const QUrlQuery authorize(pending.authorizeUrl());
        QCOMPARE(authorize.queryItemValue("code_challenge_method"), QString("S256"));
        QCOMPARE(authorize.queryItemValue("client_id"), QString("https://www.otso.run/app/"));
        QString err;
        QUrlQuery bad; bad.addQueryItem("state", "wrong"); bad.addQueryItem("code", "c");
        QVERIFY(IndieAuth::callbackCode(bad, pending, &err).isEmpty());
        QUrlQuery good; good.addQueryItem("state", pending.state); good.addQueryItem("code", "abc");
        QCOMPARE(IndieAuth::callbackCode(good, pending, &err), QString("abc"));
        std::optional<Account> account;
        IndieAuth::exchange(&http, pending, "abc", [&](std::optional<Account> a, QString token, QString e) {
            QVERIFY2(a, qPrintable(e)); QCOMPARE(token, QString("fixture-token")); account = a;
        });
        QTRY_VERIFY(account.has_value());
        QCOMPARE(account->micropub, site.url("/micropub"));
        QVERIFY(account->permits("delete"));
    }
    void redirectsKeepTokensOnOrigin() {
        QVERIFY(Http::allowsRedirect(QUrl("https://a.example/x"), QUrl("https://a.example/y"), true));
        QVERIFY(!Http::allowsRedirect(QUrl("https://a.example/x"), QUrl("https://b.example/y"), true));
        QVERIFY(!Http::allowsRedirect(QUrl("https://a.example/x"), QUrl("http://a.example/y"), false));
        QVERIFY(Http::allowsRedirect(QUrl("https://a.example/x"), QUrl("https://b.example/y"), false));
    }
};
QTEST_MAIN(NetTest)
#include "net_test.moc"
