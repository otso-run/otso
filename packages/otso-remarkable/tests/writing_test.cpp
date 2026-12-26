#include "fakesite.h"
#include "mentions.h"
#include "postlinks.h"
#include <QTemporaryDir>
#include <QtTest>

// The same cases as the Android app's PostLinksTest and MentionsTest.
class WritingTest : public QObject {
    Q_OBJECT
    static Post post(const QString &slug, const QString &name = {}, const QString &text = {}, bool draft = false) {
        Post p;
        p.url = QUrl("https://example.com/" + slug);
        p.name = name; p.text = text; p.isDraft = draft;
        return p;
    }
    static PostLinks links() {
        return PostLinks({post("bread-2", "More about bread"), post("bread", "Bread and butter"), post("cafe", QString::fromUtf8("Café notes")),
                          post("walk", {}, "Walked along the canal with a loaf of bread"), post("wip", "Bread draft", {}, true), post("photo")});
    }
    static QStringList slugs(const QList<Post> &posts) { QStringList out; for (const Post &p : posts) out << p.url.fileName(); return out; }
    static QStringList handles(const QList<FollowedAccount> &list) { QStringList out; for (const auto &a : list) out << a.handle; return out; }
    static QList<FollowedAccount> follows() {
        return {{"bluesky", "zed.example", "Alice Zed"}, {"bluesky", "alice.example", "Alice"}, {"mastodon", "alice@social.example", "Alice"}};
    }
private slots:
    void initTestCase() { qputenv("OTSO_ALLOW_LOCAL_HTTP", "1"); }

    void namesThatStartWithWhatWasTypedComeFirst() {
        QCOMPARE(slugs(links().matching("bread")), (QStringList{"bread", "bread-2", "walk"}));
        QCOMPARE(slugs(links().matching("cafe")), QStringList{"cafe"});
        QCOMPARE(links().matching("").size(), 4);
        QCOMPARE(links().matching("", 2).size(), 2);
        QVERIFY(links().matching("nothing like it").isEmpty());
    }

    void findsTheLinkBeingTyped() {
        QCOMPARE(PostLinks::query("See [[bre", 9)->name, QString("bre"));
        QCOMPARE(PostLinks::query("[[", 2)->name, QString());
        QCOMPARE(PostLinks::query("[[bread|this", 12)->label, QString("this"));
        for (const QString &text : {"[bre", "[[bread]] and", "![[bre", "if [[ -f", "[[one\ntwo"}) QVERIFY2(!PostLinks::query(text, text.size()), qPrintable(text));
        QVERIFY(!PostLinks::query("[[", 1));
    }

    void pickingAPostWritesAMarkdownLink() {
        const QString text = "See [[bre]] now";
        const Suggestion pick = links().suggestions(text, 9, true).first();
        QCOMPARE(pick.title, QString("Bread and butter"));
        QCOMPARE(pick.detail, QString("/bread"));
        QCOMPARE(pick.edit.apply(text), QString("See [Bread and butter](https://example.com/bread) now"));
        QCOMPARE(pick.edit.caret, int(QString("See [Bread and butter](https://example.com/bread)").size()));
        QCOMPARE(links().suggestions(text, 9, false).first().edit.apply(text), QString("See https://example.com/bread now"));
        QCOMPARE(links().suggestions("[[bre|this", 10, true).first().edit.apply("[[bre|this"), QString("[this](https://example.com/bread)"));
    }

    void closingTheBracketsOnAnExactNameLinksIt() {
        const QString text = QString::fromUtf8("[[café NOTES]]");
        QCOMPARE(links().closed(text, text.size(), true)->apply(text), QString::fromUtf8("[Café notes](https://example.com/cafe)"));
        QVERIFY(!links().closed("[[bread]]", 9, true));
        QVERIFY(!links().closed("[[]]", 4, true));
        QVERIFY(!PostLinks({post("a", "Same"), post("b", "Same")}).closed("[[Same]]", 8, true));
    }

    void labelsAndAddressesCannotEndTheLinkEarly() {
        QCOMPARE(PostLinks::markdown("a [b]", "https://example.com/x_(y)"), QString("[a \\[b\\]](https://example.com/x_%28y%29)"));
    }

    void aPostWithoutANameIsCalledByItsFirstWords() {
        QCOMPARE(PostLinks::label(post("a", {}, "Short  one\nsecond line")), QString("Short one"));
        const QString label = PostLinks::label(post("a", {}, QString("word ").repeated(40)));
        QVERIFY(label.size() <= 61 && label.endsWith(QString::fromUtf8("word…")));
        QVERIFY(PostLinks::label(post("a", {}, QString(200, 'x'))).size() <= 61);
    }

    void findsTheMentionBeingTyped() {
        QCOMPARE(Mentions::query("Thanks @ali", 11)->text, QString("ali"));
        QCOMPARE(Mentions::query("cc (@alice@exa", 14)->text, QString("alice@exa"));
        QCOMPARE(Mentions::query("@", 1)->text, QString());
        QVERIFY(!Mentions::query("mail me@example.com", 19));
        QVERIFY(!Mentions::query("@alice hi", 9));
    }

    void suggestsHandlesThenNames() {
        QCOMPARE(handles(Mentions::matching("ali", follows(), {"bluesky"})), (QStringList{"alice.example", "zed.example"}));
        QCOMPARE(Mentions::matching("ali", follows()).size(), 3);
        QVERIFY(Mentions::suggestions("@alice.example", 14, follows()).isEmpty());
    }

    void insertsAHandleWithASpace() {
        const QString text = "Thanks @ali for this";
        const TextEdit edit = Mentions::suggestions(text, 11, follows()).first().edit;
        QCOMPARE(edit.apply(text), QString("Thanks @alice.example for this"));
        QCOMPARE(edit.caret, int(QString("Thanks @alice.example ").size()));
        QCOMPARE(Mentions::suggestions("Hi @al", 6, follows()).first().edit.apply("Hi @al"), QString("Hi @alice.example "));
    }

    void recognisesAccounts() {
        QVERIFY(*SocialAccount::of(QUrl("https://bsky.app/profile/me.example/post/3k")) == (SocialAccount{SocialService::Bluesky, "me.example", {}}));
        QVERIFY(*SocialAccount::of(QUrl("https://mastodon.example/@me/1131")) == (SocialAccount{SocialService::Mastodon, "me", QUrl("https://mastodon.example")}));
        QVERIFY(!SocialAccount::of(QUrl("https://example.com/2026/post")));
        Post p = post("1");
        p.syndication = {QUrl("https://mastodon.example/@me/1")};
        QCOMPARE(SocialAccount::find(SocialService::Mastodon, {}, {p})->handle, QString("me"));
        QVERIFY(!SocialAccount::find(SocialService::Bluesky, {}, {p}));
    }

    void readsEachNetworksPages() {
        QString cursor;
        QCOMPARE(handles(SocialFollows::blueskyPage(R"({"follows":[{"handle":"b.example","displayName":"Bee"},{"handle":"handle.invalid"}],"cursor":"c1"})", &cursor)), QStringList{"b.example"});
        QCOMPARE(cursor, QString("c1"));
        QCOMPARE(handles(SocialFollows::mastodonPage(R"([{"acct":"near","display_name":"Near"},{"acct":"far@other.example"}])", "social.example")),
                 (QStringList{"near@social.example", "far@other.example"}));
        QCOMPARE(SocialFollows::nextLink("<https://a.example/x?max_id=7>; rel=\"next\", <https://a.example/y>; rel=\"prev\""), QUrl("https://a.example/x?max_id=7"));
        QVERIFY(SocialFollows::nextLink("<https://a.example/y>; rel=\"prev\"").isEmpty());
    }

    // Both pages of a made-up instance, over HTTP; the second page's link comes in the first one's header.
    void readsFollowsFromAnInstance() {
        QTcpServer server;
        QVERIFY(server.listen(QHostAddress::LocalHost));
        const QString base = QString("http://127.0.0.1:%1").arg(server.serverPort());
        connect(&server, &QTcpServer::newConnection, &server, [&] {
            QTcpSocket *s = server.nextPendingConnection();
            connect(s, &QTcpSocket::readyRead, s, [s, base] {
                const QByteArray path = s->readAll().split(' ').value(1);
                QByteArray body = R"([{"acct":"near","display_name":"Near"}])", extra;
                if (path.contains("lookup")) body = R"({"id":"42"})";
                else if (path.contains("max_id")) body = R"([{"acct":"far@other.example","display_name":"Far"},{"acct":"near"}])";
                else extra = "Link: <" + base.toUtf8() + "/api/v1/accounts/42/following?max_id=7>; rel=\"next\"\r\n";
                s->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n" + extra + "Content-Length: " + QByteArray::number(body.size()) + "\r\n\r\n" + body);
                s->disconnectFromHost();
            });
        });
        Http http;
        std::optional<QList<FollowedAccount>> found;
        bool answered = false;
        SocialFollows::fetch(&http, {SocialService::Mastodon, "me", QUrl(base)}, [&](auto f) { found = f; answered = true; });
        QTRY_VERIFY(answered);
        QVERIFY(found);
        QCOMPARE(handles(*found), (QStringList{"near@127.0.0.1", "far@other.example"}));
    }

    void keepsFollowsForADay() {
        QTemporaryDir dir;
        const Store store(dir.path());
        const FollowStore kept(&store);
        const QUrl me("https://example.com/");
        const qint64 now = 1000000000000;
        QCOMPARE(kept.due(me, now).size(), 2);
        kept.keep(me, SocialService::Bluesky, {{"bluesky", "a.example", "A"}}, now);
        kept.keep(me, SocialService::Mastodon, {{"mastodon", "b@social.example", "B"}}, now);
        QVERIFY(kept.due(me, now + 3600000).isEmpty());
        QCOMPARE(kept.due(me, now + 90000000).size(), 2);
        kept.keep(me, SocialService::Bluesky, {{"bluesky", "c.example", "C"}}, now);
        QCOMPARE(handles(kept.load(me)), (QStringList{"b@social.example", "c.example"}));
        QVERIFY(kept.load(QUrl("https://other.example/")).isEmpty());
    }
};
QTEST_GUILESS_MAIN(WritingTest)
#include "writing_test.moc"
