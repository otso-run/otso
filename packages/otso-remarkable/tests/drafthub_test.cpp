#include "drafthub.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QElapsedTimer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QtTest>

// A made-up drafts hub on 127.0.0.1: one document per draft, merged as the real hub's Durable Object does.
class FakeHub {
public:
    std::map<QString, std::unique_ptr<DraftDoc>> docs;
    QString token = "fixture-token";
    QStringList requests;
    // Runs before a draft is read or merged, until it returns true: another device's change landing while a round runs.
    std::function<bool(const QString &id)> meanwhile;

    FakeHub() {
        QObject::connect(&server, &QTcpServer::newConnection, [this] {
            while (QTcpSocket *s = server.nextPendingConnection()) {
                auto *buf = new QByteArray;
                QObject::connect(s, &QTcpSocket::disconnected, s, [s, buf] { delete buf; s->deleteLater(); });
                QObject::connect(s, &QTcpSocket::readyRead, s, [this, s, buf] {
                    buf->append(s->readAll());
                    const int end = buf->indexOf("\r\n\r\n");
                    if (end < 0) return;
                    const QList<QByteArray> lines = buf->left(end).split('\n');
                    const QList<QByteArray> first = lines[0].trimmed().split(' ');
                    int length = 0;
                    QByteArray auth;
                    for (const QByteArray &l : lines) {
                        if (l.toLower().startsWith("content-length:")) length = l.mid(15).trimmed().toInt();
                        if (l.toLower().startsWith("authorization:")) auth = l.mid(14).trimmed();
                    }
                    if (buf->size() < end + 4 + length) return;
                    const QByteArray body = buf->mid(end + 4, length);
                    buf->clear();
                    handle(s, first.value(0), QString::fromLatin1(first.value(1)), auth, body);
                });
            }
        });
        server.listen(QHostAddress::LocalHost, 0);
    }
    QString url() const { return QString("http://127.0.0.1:%1/v1/drafts").arg(server.serverPort()); }

private:
    QTcpServer server;
    static void send(QTcpSocket *s, int status, const QByteArray &body, const QByteArray &type = "application/json") {
        s->write("HTTP/1.1 " + QByteArray::number(status) + " X\r\nContent-Type: " + type + "\r\nContent-Length: " +
                 QByteArray::number(body.size()) + "\r\nConnection: close\r\n\r\n" + body);
        s->disconnectFromHost();
    }
    void handle(QTcpSocket *s, const QByteArray &method, const QString &path, const QByteArray &auth, const QByteArray &body) {
        requests << QString::fromLatin1(method) + " " + path;
        if (auth != "Bearer " + token.toLatin1()) { send(s, 401, R"({"error":"invalid_token"})"); return; }
        const QString id = path.mid(QString("/v1/drafts").size()).remove('/').toUpper();
        if (id.isEmpty()) {
            QJsonArray list;
            for (auto &[key, doc] : docs) {
                const std::optional<Draft> d = doc->read(key);
                list << QJsonObject{{"id", key}, {"title", d ? d->title : QString()}, {"modified", double(doc->modified())},
                                    {"deleted", doc->isDeleted()}, {"heads", QJsonArray::fromStringList(doc->heads())}};
            }
            send(s, 200, QJsonDocument(QJsonObject{{"drafts", list}}).toJson());
            return;
        }
        if ((method == "GET" || method == "POST") && meanwhile && meanwhile(id)) meanwhile = nullptr;
        auto it = docs.find(id);
        if (method == "GET") {
            if (it == docs.end()) send(s, 404, "{}");
            else send(s, 200, it->second->save(), "application/octet-stream");
        } else if (method == "POST") {
            std::optional<DraftDoc> incoming = DraftDoc::load(body);
            if (!incoming) { send(s, 400, "{}"); return; }
            if (it == docs.end()) it = docs.emplace(id, std::make_unique<DraftDoc>()).first;
            it->second->merge(*incoming);
            send(s, 200, it->second->save(), "application/octet-stream");
        } else if (method == "DELETE") {
            if (it != docs.end()) it->second->markDeleted(QDateTime::currentMSecsSinceEpoch());
            send(s, 204, "");
        }
    }
};

// One device: its own documents folder and its own drafts, synced through the fake hub.
struct Device {
    QTemporaryDir dir;
    Http http;
    DraftHubClient client;
    DraftDocStore store;
    DraftHubSync sync;
    QMap<QString, Draft> drafts;
    QString open;
    QSet<QString> refuse;   // drafts the app can't take changes to right now
    QList<DraftHubSync::Change> changes;   // every change the app took
    explicit Device(FakeHub &hub, const QString &token = "fixture-token")
        : client(&http, hub.url(), [token] { return token; }), store(dir.filePath("automerge")), sync(&client, &store) {}

    DraftHubSync::Result round() {
        std::optional<DraftHubSync::Result> result;
        sync.sync(drafts.values(), open, [this](const DraftHubSync::Change &c) {
            if (c.id == open.toUpper() || refuse.contains(c.id)) return false;
            changes << c;
            if (c.remove) drafts.remove(c.id);
            else if (c.replace) { drafts.remove(c.id); drafts[c.draft.id] = c.draft; }
            else drafts[c.id] = c.draft;
            return true;
        }, [&](DraftHubSync::Result r) { result = r; });
        QElapsedTimer timer;
        timer.start();
        while (!result && timer.elapsed() < 10000) QCoreApplication::processEvents(QEventLoop::AllEvents, 50);
        if (!result) qFatal("the sync round never finished");
        return *result;
    }
};

class DraftHubTest : public QObject {
    Q_OBJECT
    static Draft article(const QString &body) {
        Draft d(PostKind::Article);
        d.id = "0A1B2C3D-0000-4000-8000-000000000001";
        d.title = "Trip notes";
        d.content = body;
        d.tags = "travel, notes";
        d.fields = {{"rating", "5"}};
        return d;
    }
private slots:
    void initTestCase() { qputenv("OTSO_ALLOW_LOCAL_HTTP", "1"); }

    void documentRoundTripsTheDraft() {
        DraftDoc doc;
        Draft d = article(QString::fromUtf8("Day one 😀"));
        d.syndication = {"https://bsky.app"};
        QVERIFY(doc.write(d, 1000));
        QVERIFY(!doc.write(d, 2000));
        const Draft back = *doc.read(d.id);
        QVERIFY(back.position == 1000.0);   // where it was made, until it is moved
        d.position = back.position;
        QVERIFY(DraftDocs::same(back, d));
        QCOMPARE(back.tags, QString("travel, notes"));
        QCOMPARE(doc.modified(), qint64(1000));
    }

    // Moving a draft in the person's own order reaches the other devices, beside an edit made there meanwhile.
    void aMoveOnOneDeviceReachesTheOther() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        const Draft made = article("Day one");
        phone.drafts[made.id] = made;
        phone.round();
        tablet.round();
        QVERIFY(tablet.drafts[made.id].position);
        const QDateTime before = tablet.drafts[made.id].modified;
        tablet.drafts[made.id].position = 1796498008123.0626;
        phone.drafts[made.id].content = "Day one\n\nDay two";
        QThread::msleep(5);
        phone.round();
        tablet.round();
        phone.round();
        for (Device *d : {&phone, &tablet}) {
            QVERIFY(d->drafts[made.id].position == 1796498008123.0626);
            QCOMPARE(d->drafts[made.id].content, QString("Day one\n\nDay two"));
        }
        // A move alone doesn't make the draft newer.
        const QDateTime edited = phone.drafts[made.id].modified;
        QVERIFY(edited > before);
        tablet.drafts[made.id].position = 5.5;
        tablet.round();
        phone.round();
        QVERIFY(phone.drafts[made.id].position == 5.5);
        QCOMPARE(phone.drafts[made.id].modified, edited);
        // Nothing left to settle.
        const auto again = tablet.round();
        QVERIFY(again.saved.isEmpty() && again.removed.isEmpty());
    }

    // The tablet imported a GitHub file under an id of its own; the phone's copy of that file is already on the hub.
    void aCopyImportedFromTheSameFileTakesTheHubsDraftInstead() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        Draft theirs = article("Day one");
        theirs.id = "ABCDEF12-0000-4000-8000-000000000001";
        phone.drafts[theirs.id] = theirs;
        phone.round();
        Draft mine = theirs;
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        mine.content = "Day one\n\nDay two";
        tablet.drafts[mine.id] = mine;
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("abcdef12") : id.left(8); };
        const auto r = tablet.round();
        QVERIFY(!r.problem);
        QCOMPARE(r.removed, QStringList{mine.id});
        QCOMPARE(tablet.drafts.keys(), QStringList{theirs.id});
        // One draft on the hub: its version stays, untouched; the tablet's is kept there as a deleted draft.
        QCOMPARE(hub.docs[theirs.id]->read(theirs.id)->content, QString("Day one"));
        QVERIFY(hub.docs[mine.id.toUpper()]->isDeleted());
        QCOMPARE(hub.docs[mine.id.toUpper()]->read(mine.id)->content, QString("Day one\n\nDay two"));
        // It went up already deleted, in one request.
        QVERIFY(hub.requests.filter("DELETE").isEmpty());
        // Nothing left to settle.
        const auto again = tablet.round();
        QVERIFY(again.saved.isEmpty() && again.removed.isEmpty());
    }

    // The tablet's words changed after a stopped round kept its earlier version as history: those are kept too.
    void anAdoptionRetriedAfterAnEditKeepsTheEditInHistory() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        Draft theirs = article("Day one");
        theirs.id = "ABCDEF12-0000-4000-8000-000000000001";
        phone.drafts[theirs.id] = theirs;
        phone.round();
        Draft mine = theirs;
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        mine.content = "Day one\n\nDay two";
        DraftDoc archive;
        archive.write(mine, 2000);
        archive.markDeleted(2000);
        hub.docs[mine.id.toUpper()] = std::make_unique<DraftDoc>(archive.fork());
        mine.content = "Day one\n\nDay two\n\nDay three";
        tablet.drafts[mine.id] = mine;
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("abcdef12") : id.left(8); };
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{theirs.id});
        QVERIFY(hub.docs[mine.id.toUpper()]->isDeleted());
        QCOMPARE(hub.docs[mine.id.toUpper()]->read(mine.id)->content, QString("Day one\n\nDay two\n\nDay three"));
    }

    // A round stopped right after keeping the tablet's version as history: the next one still adopts.
    void anAdoptionCutShortFinishesOnTheNextRound() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        Draft theirs = article("Day one");
        theirs.id = "ABCDEF12-0000-4000-8000-000000000001";
        phone.drafts[theirs.id] = theirs;
        phone.round();
        Draft mine = theirs;
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        mine.content = "Day one\n\nDay two";
        DraftDoc archive;
        archive.write(mine, 2000);
        archive.markDeleted(2000);
        hub.docs[mine.id.toUpper()] = std::make_unique<DraftDoc>(archive.fork());
        const int posts = hub.requests.filter("POST").size();
        tablet.drafts[mine.id] = mine;
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("abcdef12") : id.left(8); };
        const auto r = tablet.round();
        QVERIFY(!r.problem);
        QCOMPARE(tablet.drafts.keys(), QStringList{theirs.id});
        QCOMPARE(tablet.drafts[theirs.id].content, QString("Day one"));
        QCOMPARE(hub.requests.filter("POST").size(), posts);   // nothing sent again
        QVERIFY(hub.docs[mine.id.toUpper()]->isDeleted());
    }

    // Before this fix the tablet and the phone each sent their copy of one GitHub file.
    void copiesAlreadyOnTheHubBecomeOne() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        Draft mine = article("Old words");
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        tablet.drafts[mine.id] = mine;
        tablet.round();
        Draft theirs = mine;
        theirs.id = "ABCDEF12-0000-4000-8000-000000000001";
        theirs.content = "New words";
        phone.drafts[theirs.id] = theirs;
        phone.round();
        QCOMPARE(int(hub.docs.size()), 2);
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("ABCDEF12") : id.left(8); };
        tablet.round();
        // The copy every other device matches stays, and the tablet's goes (its history stays on the hub).
        QCOMPARE(tablet.drafts.keys(), QStringList{theirs.id});
        QCOMPARE(tablet.drafts[theirs.id].content, QString("New words"));
        QVERIFY(hub.docs[mine.id]->isDeleted());
        phone.round();
        QCOMPARE(phone.drafts.keys(), QStringList{theirs.id});
    }

    // Three copies: the newest words win, whichever order the copies are gone through in.
    void theNewestOfThreeCopiesWins() {
        FakeHub hub;
        Device tablet(hub);
        Draft base = article("One");
        base.id = "ABCDEF12-0000-4000-8000-000000000001";
        QStringList contents{"One", "Two", "Three"};
        for (int i = 0; i < 3; ++i) {
            Draft d = base;
            d.id = QString("ABCDEF12-0000-4000-8000-00000000000%1").arg(i + 1);
            d.content = contents[i];
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, 1000 * (i + 1));
            hub.docs[d.id] = std::move(doc);
        }
        tablet.round();
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{base.id});
        QCOMPARE(tablet.drafts[base.id].content, QString("Three"));
    }

    // The phone makes two copies one while the tablet's round is under way: the newest words go in once.
    void twoDevicesMakingCopiesOneAtOnceWriteTheWordsOnce() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Hello world");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "Hello brave world";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        // The phone's change lands just after the tablet has read the copy that stays for the copies step.
        int reads = 0;
        hub.meanwhile = [&](const QString &id) {
            if (id != older.id || ++reads < 2) return false;
            DraftDoc promoted = hub.docs[older.id]->fork();
            Draft asKept = newer;
            asKept.id = older.id;
            promoted.write(asKept, 3000);
            hub.docs[older.id]->merge(promoted);
            return true;
        };
        tablet.round();
        tablet.round();
        QCOMPARE(hub.docs[older.id]->read(older.id)->content, QString("Hello brave world"));
        QVERIFY(hub.docs[newer.id]->isDeleted());
        // The tablet took the phone's change too, not only the hub.
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].content, QString("Hello brave world"));
    }

    // Someone types into the copy that stays after the tablet picked the newest copy: that typing isn't written over.
    void aCopyThatStaysEditedDuringTheRoundKeepsThatEdit() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "New words";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        hub.meanwhile = [&](const QString &id) {
            if (id != older.id) return false;
            Draft typed = older;
            typed.content = "Latest words";
            hub.docs[older.id]->write(typed, QDateTime::currentMSecsSinceEpoch() + 60000);
            return true;
        };
        tablet.round();
        QCOMPARE(hub.docs[older.id]->read(older.id)->content, QString("Latest words"));
        QVERIFY(!hub.docs[newer.id]->isDeleted());
        // The next round sees the copy that stays is now the newest and keeps its words.
        tablet.round();
        QCOMPARE(hub.docs[older.id]->read(older.id)->content, QString("Latest words"));
        QVERIFY(hub.docs[newer.id]->isDeleted());
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].content, QString("Latest words"));
    }

    void theCopyThatStaysKeepsItsOwnDrawingWhenNewerWordsComeIn() {
        FakeHub hub;
        Device tablet(hub);
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        older.attachments << pic;
        Draft newer = article("New words");
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        tablet.drafts[older.id].attachments[0].path = pic.path;   // the drawing's file is on the tablet
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].content, QString("New words"));
        QCOMPARE(tablet.drafts[older.id].attachments.size(), 1);
        QCOMPARE(tablet.drafts[older.id].attachments[0].path, pic.path);
    }

    // The tablet's own copy adopts the older of two hub copies in the same round that makes them one.
    void adoptingTheOlderCopyFirstStillKeepsTheNewestWords() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "New words";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        Draft mine = older;
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        mine.content = "Tablet words";
        tablet.drafts[mine.id] = mine;
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("ABCDEF12") : id.left(8); };
        tablet.round();
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].content, QString("New words"));
    }

    void aCopyWhoseSaveWasRefusedIsNotMerged() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "New words";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        Draft newest = newer;
        newest.content = "Newest words";
        hub.docs[newer.id]->write(newest, 3500);
        // The tablet can't take the newer copy's change yet.
        tablet.refuse << newer.id;
        tablet.round();
        QVERIFY(!hub.docs[newer.id]->isDeleted());
        QCOMPARE(hub.docs[newer.id]->read(newer.id)->content, QString("Newest words"));
        QCOMPARE(hub.docs[older.id]->read(older.id)->content, QString("Old words"));
    }

    // Another device makes the copies one: a drawing only the tablet has, in the copy that went, stays.
    void aDrawingOnlyTheTabletHasSurvivesCopiesMadeOneElsewhere() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        auto byFile = [](const QString &id) { return id.left(8).toUpper(); };
        phone.sync.key = byFile;
        tablet.sync.key = byFile;
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        Draft newer = article("New words");
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.attachments << pic;
        tablet.drafts[newer.id] = newer;
        tablet.round();
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        auto doc = std::make_unique<DraftDoc>();
        doc->write(older, 1000);
        hub.docs[older.id] = std::move(doc);
        phone.round();
        phone.round();
        QVERIFY(hub.docs[newer.id]->isDeleted());
        for (int i = 0; i < 3; ++i) tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        // The copy that stays takes over the removed copy's file in the GitHub folder.
        bool handedOver = false;
        for (const auto &c : tablet.changes) if (c.remove && c.id == newer.id) handedOver = c.into == older.id;
        QVERIFY(handedOver);
        QCOMPARE(tablet.drafts[older.id].content, QString("New words"));
        QCOMPARE(tablet.drafts[older.id].attachments.size(), 1);
        QCOMPARE(tablet.drafts[older.id].attachments[0].path, pic.path);
    }

    // The tablet already has the copy that stays, but can't save into it yet (here: refused). The copy that went
    // keeps its drawing until the one that stays has it.
    void aDrawingWaitsUntilTheCopyThatStaysHasIt() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        auto byFile = [](const QString &id) { return id.left(8).toUpper(); };
        phone.sync.key = byFile;
        tablet.sync.key = byFile;
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        auto doc = std::make_unique<DraftDoc>();
        doc->write(older, 1000);
        hub.docs[older.id] = std::move(doc);
        tablet.sync.key = [](const QString &id) { return id; };   // both copies on the tablet, not matched yet
        tablet.round();
        Draft newer = article("New words");
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.attachments << pic;
        tablet.drafts[newer.id] = newer;
        tablet.round();
        tablet.sync.key = byFile;
        QVERIFY(tablet.drafts.contains(older.id));
        phone.round();
        phone.round();
        QVERIFY(hub.docs[newer.id]->isDeleted());
        tablet.refuse << older.id;
        for (int i = 0; i < 3; ++i) tablet.round();
        QVERIFY(tablet.drafts.contains(newer.id));
        QCOMPARE(tablet.drafts[newer.id].attachments.size(), 1);
        tablet.refuse.clear();
        for (int i = 0; i < 3; ++i) tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].attachments.size(), 1);
        QCOMPARE(tablet.drafts[older.id].attachments[0].path, pic.path);
    }

    // The copy that stays lists the drawing here without its file, and a newer version of it on the hub doesn't list
    // the drawing at all. The copy that went keeps the drawing until the copy that stays, as accepted, has it.
    void aDrawingIsKeptWhenTheHubsVersionOfTheCopyThatStaysDropsIt() {
        FakeHub hub;
        Device tablet(hub);
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        Draft newer = article("New words");
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.attachments << pic;
        tablet.drafts[newer.id] = newer;
        tablet.round();
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Attachment listed = pic;
        listed.path.clear();
        older.attachments << listed;
        auto doc = std::make_unique<DraftDoc>();
        doc->write(older, 1000);
        hub.docs[older.id] = std::move(doc);
        tablet.open = newer.id;
        tablet.round();
        tablet.open.clear();
        QVERIFY(tablet.drafts.contains(older.id));
        QVERIFY(tablet.drafts[older.id].attachments.value(0).path.isEmpty());
        // Another device drops the drawing from the older copy, and deletes the newer one.
        Draft dropped = older;
        dropped.content = "New words";
        dropped.attachments.clear();
        hub.docs[older.id]->write(dropped, 3000);
        hub.docs[newer.id]->markDeleted(3000);
        for (int i = 0; i < 3; ++i) tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].attachments.size(), 1);
        QCOMPARE(tablet.drafts[older.id].attachments[0].path, pic.path);
    }

    // The copy that stays already has the newest words, so nothing is written into it; another device deletes it just
    // as the tablet is about to delete the other copy. That copy stays, so the draft isn't lost everywhere.
    void theLastLiveCopyIsNotDeletedWhenTheOneThatStaysWentMeanwhile() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("New words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "Old words";
        for (const auto &[d, created, changed] : {std::tuple{older, 1000, 3000}, std::tuple{newer, 2000, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, created);
            if (changed != created) doc->write(d, changed);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        // Deleted after the round's listing and the tablet's own sends of it, before the other copy goes.
        int reads = 0;
        hub.meanwhile = [&](const QString &id) {
            if (!(id == older.id && ++reads == 3) && id != newer.id) return false;
            hub.docs[older.id]->markDeleted(4500);
            return true;
        };
        tablet.round();
        QVERIFY(!hub.docs[newer.id]->isDeleted());
    }

    void aCopyEditedElsewhereDuringTheRoundIsNotDeleted() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "New words";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        // Someone types into the newer copy on another device just as the tablet is about to delete it.
        int reads = 0;
        hub.meanwhile = [&](const QString &id) {
            if (id != newer.id || ++reads < 1) return false;
            Draft more = newer;
            more.content = "New words, and more";
            hub.docs[newer.id]->write(more, 4500);
            return true;
        };
        tablet.round();
        QVERIFY(!hub.docs[newer.id]->isDeleted());
        QCOMPARE(hub.docs[newer.id]->read(newer.id)->content, QString("New words, and more"));
    }

    // The newest copy's words go into the one that stays with that copy's own time: a copy edited elsewhere during
    // the round, after that time, still wins on the next round.
    void aCopyEditedDuringTheRoundStillWinsTheNextRound() {
        FakeHub hub;
        Device tablet(hub);
        Draft older = article("Old words");
        older.id = "ABCDEF12-0000-4000-8000-000000000001";
        Draft newer = older;
        newer.id = "ABCDEF12-0000-4000-8000-000000000002";
        newer.content = "New words";
        for (const auto &[d, at] : {std::pair{older, 1000}, std::pair{newer, 2000}}) {
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, at);
            hub.docs[d.id] = std::move(doc);
        }
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        // An offline device's edit to the newer copy, made at 3000, arrives as the tablet is about to delete it.
        hub.meanwhile = [&](const QString &id) {
            if (id != newer.id) return false;
            Draft more = newer;
            more.content = "New words, and more";
            DraftDoc offline = hub.docs[newer.id]->fork();
            offline.write(more, 3000);
            hub.docs[newer.id]->merge(offline);
            return true;
        };
        tablet.round();
        QVERIFY(!hub.docs[newer.id]->isDeleted());
        tablet.round();
        QCOMPARE(hub.docs[older.id]->read(older.id)->content, QString("New words, and more"));
        QVERIFY(hub.docs[newer.id]->isDeleted());
        QCOMPARE(tablet.drafts.keys(), QStringList{older.id});
        QCOMPARE(tablet.drafts[older.id].content, QString("New words, and more"));
    }

    void anAdoptedCopyKeepsAPictureOnlyThisDeviceHas() {
        FakeHub hub;
        Device phone(hub), tablet(hub);
        Draft theirs = article("Edited on the phone");
        theirs.id = "ABCDEF12-0000-4000-8000-000000000001";
        phone.drafts[theirs.id] = theirs;
        phone.round();
        Draft mine = theirs;
        mine.id = "9F9F9F9F-0000-4000-8000-0000000000AA";
        mine.content = "Day one";
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        mine.attachments << pic;
        tablet.drafts[mine.id] = mine;
        tablet.sync.key = [](const QString &id) { return id.startsWith("9F9F9F9F") ? QString("ABCDEF12") : id.left(8); };
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{theirs.id});
        const Draft adopted = tablet.drafts[theirs.id];
        QCOMPARE(adopted.content, QString("Edited on the phone"));
        QCOMPARE(adopted.attachments.size(), 1);
        QCOMPARE(adopted.attachments[0].path, pic.path);
    }

    void aPictureOnlyACopyThatGoesHasStaysWithTheDraft() {
        FakeHub hub;
        Device tablet(hub);
        Draft base = article("One");
        base.id = "ABCDEF12-0000-4000-8000-000000000001";
        QStringList contents{"One", "Two", "Three"};
        // The second copy is the tablet's, with a drawing only the tablet has; it is neither the first nor the newest.
        Attachment pic = Attachment::make("/tmp/otso-test-drawing.png", "image/png");
        for (int i = 0; i < 3; ++i) {
            Draft d = base;
            d.id = QString("ABCDEF12-0000-4000-8000-00000000000%1").arg(i + 1);
            d.content = contents[i];
            if (i == 1) d.attachments << pic;
            auto doc = std::make_unique<DraftDoc>();
            doc->write(d, 1000 * (i + 1));
            hub.docs[d.id] = std::move(doc);
        }
        // The hub has the drawing's name; its file is on the tablet.
        tablet.drafts = {};
        tablet.sync.key = [](const QString &id) { return id; };   // copies not matched yet, as before this fix
        tablet.round();
        tablet.sync.key = [](const QString &id) { return id.left(8).toUpper(); };
        const QString second = "ABCDEF12-0000-4000-8000-000000000002";
        QCOMPARE(tablet.drafts.size(), 3);
        QCOMPARE(tablet.drafts[second].attachments.size(), 1);
        tablet.drafts[second].attachments[0].path = pic.path;
        tablet.round();
        QCOMPARE(tablet.drafts.keys(), QStringList{base.id});
        QCOMPARE(tablet.drafts[base.id].content, QString("Three"));
        QCOMPARE(tablet.drafts[base.id].attachments.size(), 1);
        QCOMPARE(tablet.drafts[base.id].attachments[0].path, pic.path);
    }

    void aRoundSkipsDraftsUnchangedHereAndOnTheHub() {
        FakeHub hub;
        Device tablet(hub), phone(hub);
        for (int i = 1; i <= 3; ++i) { Draft d = article(QString("Draft %1").arg(i)); d.id = QString("%1A1B2C3D-0000-4000-8000-000000000001").arg(i); tablet.drafts[d.id] = d; }
        tablet.round();
        tablet.round();
        hub.requests.clear();
        const auto r = tablet.round();
        QVERIFY(r.saved.isEmpty() && r.removed.isEmpty());
        QCOMPARE(hub.requests, QStringList{"GET /v1/drafts"});
        // Another device's change still comes in.
        phone.round();
        const QString first = "1A1B2C3D-0000-4000-8000-000000000001";
        phone.drafts[first].content = "Changed elsewhere";
        phone.round();
        tablet.round();
        QCOMPARE(tablet.drafts[first].content, QString("Changed elsewhere"));
    }

    void addressesAreNormalized() {
        QCOMPARE(DraftHubClient::normalize("drafts.example.com/v1/drafts/"), QString("https://drafts.example.com"));
        Http http;
        DraftHubClient c(&http, "https://drafts.example.com", [] { return QString(); });
        QCOMPARE(c.socketUrl("ABC").toString(), QString("wss://drafts.example.com/v1/drafts/ABC/sync"));
    }

    void draftsReachOtherDevicesAndEditsMerge() {
        FakeHub hub;
        Device tablet(hub), phone(hub);
        const Draft d = article("Day one");
        tablet.drafts[d.id] = d;
        QVERIFY(!tablet.round().problem);
        auto r = phone.round();
        QCOMPARE(r.saved.size(), 1);
        QCOMPARE(phone.drafts[d.id].content, QString("Day one"));

        // Both change it before syncing again: both edits are kept.
        tablet.drafts[d.id].content = "Day one\n\nDay two";
        phone.drafts[d.id].title = "Trip notes, final";
        tablet.round();
        phone.round();
        tablet.round();
        QCOMPARE(tablet.drafts[d.id].content, QString("Day one\n\nDay two"));
        QCOMPARE(tablet.drafts[d.id].title, QString("Trip notes, final"));
        QCOMPARE(phone.drafts[d.id].content, QString("Day one\n\nDay two"));
    }

    void aCopyThatIsBehindNeverUndoesOtherEdits() {
        FakeHub hub;
        Device tablet(hub), phone(hub);
        const Draft d = article("Hello");
        tablet.drafts[d.id] = d;
        tablet.round();
        phone.round();
        phone.drafts[d.id].content = "Hello there";
        phone.round();
        // The tablet hasn't heard yet and adds a word at the start.
        tablet.drafts[d.id].content = "Oh, Hello";
        tablet.round();
        QCOMPARE(tablet.drafts[d.id].content, QString("Oh, Hello there"));
    }

    void deletionsReachEveryDeviceUnlessChangedSince() {
        FakeHub hub;
        Device tablet(hub), phone(hub);
        const Draft d = article("Hello");
        tablet.drafts[d.id] = d;
        tablet.round();
        phone.round();
        tablet.drafts.remove(d.id);
        tablet.sync.deleted(d.id);
        tablet.round();
        QCOMPARE(phone.round().removed, QStringList{d.id});
        QVERIFY(phone.drafts.isEmpty());

        // Another draft: deleted on the tablet after the phone added a paragraph and changed it again.
        Draft other = article("First");
        other.id = "0A1B2C3D-0000-4000-8000-000000000002";
        phone.drafts[other.id] = other;
        phone.round();
        tablet.round();
        phone.drafts[other.id].content = "First\n\nSecond";
        phone.round();
        tablet.drafts.remove(other.id);
        tablet.sync.deleted(other.id);
        tablet.round();
        phone.drafts[other.id].title = "Kept";
        phone.round();
        QVERIFY(!hub.docs[other.id]->isDeleted());
        const Draft kept = *hub.docs[other.id]->read(other.id);
        QCOMPARE(kept.title, QString("Kept"));
        QCOMPARE(kept.content, QString("First\n\nSecond"));
        QCOMPARE(tablet.round().saved.size(), 1);
    }

    void aDraftSavedDuringARoundIsNotTakenBack() {
        FakeHub hub;
        Device a(hub);
        const Draft v1 = article("First");
        a.drafts[v1.id] = v1;
        a.round();
        // A round starts with the tablet's copy as it was, and while it waits on the hub the composer opens
        // the draft and saves newer text.
        std::optional<DraftHubSync::Result> result;
        a.sync.sync(a.drafts.values(), QString(), [](const DraftHubSync::Change &) { return false; },
                    [&](DraftHubSync::Result r) { result = r; });
        Draft v2 = v1;
        v2.content = "First, then second";
        a.sync.open(v1, 3000);
        DraftDoc &doc = a.sync.document(v1.id);
        doc.write(v2, 4000);
        a.sync.keep(v1.id, false, doc.save());
        QTRY_VERIFY(result.has_value());
        QCOMPARE(a.sync.document(v1.id).read(v1.id)->content, v2.content);
    }

    void picturesFromOtherDevicesKeepTheirKeys() {
        DraftDoc doc;
        Draft d = article("![a drawing](otso-attachment:ab12cd34)");
        Attachment pic;
        pic.id = "ab12cd34-1111-4111-8111-111111111111";
        pic.mimeType = "image/png";
        pic.filename = "drawing-ab12cd34.png";
        pic.remoteUrl = QUrl("https://example.com/media/drawing-ab12cd34.png");
        d.attachments << pic;
        QVERIFY(doc.write(d, 1000));
        const Draft back = *doc.read(d.id);
        QCOMPARE(back.attachments.size(), 1);
        QVERIFY(back.attachments[0].id.startsWith("ab12cd34"));
    }

    void customSocialTextTravels() {
        DraftDoc doc;
        Draft d = article("Body");
        SocialCopy copy;
        copy.shared = {"First post", "Second post"};
        copy.targets["https://bsky.app"] = {"Just for Bluesky"};
        copy.separate = true;
        copy.linkBack = false;
        d.socialCopy = copy;
        QVERIFY(doc.write(d, 1000));
        const Draft back = *doc.read(d.id);
        QVERIFY(back.socialCopy.has_value());
        QVERIFY(*back.socialCopy == copy);
        // Cleared on one device, cleared on the others.
        Draft cleared = d;
        cleared.socialCopy.reset();
        QVERIFY(doc.write(cleared, 2000));
        QVERIFY(!doc.read(d.id, &d)->socialCopy.has_value());
    }

    void aCancelledRoundSendsNothingMore() {
        FakeHub hub;
        Device a(hub);
        a.drafts[article("Hello").id] = article("Hello");
        std::optional<DraftHubSync::Result> result;
        a.sync.sync(a.drafts.values(), QString(), [](const DraftHubSync::Change &) { return true; },
                    [&](DraftHubSync::Result r) { result = r; });
        a.sync.cancel();
        QTRY_VERIFY(result.has_value());
        QVERIFY(hub.docs.empty());
        QVERIFY(!hub.requests.join(' ').contains("POST"));
    }

    void theOpenDraftIsLeftToTheLiveSession() {
        FakeHub hub;
        Device tablet(hub);
        const Draft d = article("Typing");
        tablet.drafts[d.id] = d;
        tablet.open = d.id;
        tablet.round();
        QVERIFY(hub.docs.empty());
    }

    void aRefusedTokenAsksToSignIn() {
        FakeHub hub;
        Device tablet(hub, "old");
        tablet.drafts["X"] = article("Hello");
        const auto r = tablet.round();
        QVERIFY(r.problem && r.problem->signIn);
    }

    void liveSessionsExchangeTyping() {
        DraftDoc hubDoc, a, b;
        a.write(article("Dictated"), 1);
        DraftSyncState ha, hb, sa, sb;
        auto pump = [&] {
            for (int i = 0; i < 10; ++i) {
                QByteArray m;
                if (!(m = sa.generate(a)).isEmpty()) ha.receive(hubDoc, m);
                if (!(m = ha.generate(hubDoc)).isEmpty()) sa.receive(a, m);
                if (!(m = sb.generate(b)).isEmpty()) hb.receive(hubDoc, m);
                if (!(m = hb.generate(hubDoc)).isEmpty()) sb.receive(b, m);
            }
        };
        pump();
        QCOMPARE(b.read("x")->content, QString("Dictated"));
        Draft typed = *b.read("x");
        typed.content = "Typed. Dictated";
        b.write(typed, 2);
        pump();
        QCOMPARE(a.read("x")->content, QString("Typed. Dictated"));
        QVERIFY(sa.inSync(a));
    }
    // Cursors: the tablet's caret goes out as a presence frame, and another device's stays on its word as text arrives.
    void cursorsFollowTheirWords() {
        DraftDoc tabletDoc, phoneDoc;
        Draft d = article(QString::fromUtf8("Hello 😀 world"));
        tabletDoc.write(d, 1);
        phoneDoc.merge(tabletDoc);
        QList<QByteArray> sent;
        LiveDraft tablet(d.id, tabletDoc, [&](const QByteArray &m) { sent << m; });
        LiveDraft phone(d.id, phoneDoc, nullptr);

        // The caret before "world": 9 UTF-16 units (the emoji takes two), 8 code points.
        const QByteArray frame = tablet.presence("reMarkable", 9);
        const QJsonObject o = QJsonDocument::fromJson(frame).object();
        QCOMPARE(o["type"].toString(), QString("presence"));
        QCOMPARE(o["name"].toString(), QString("reMarkable"));
        QCOMPARE(o["index"].toInt(), 8);
        QVERIFY(!o["cursor"].toString().isEmpty());
        QVERIFY(tablet.presence("reMarkable", 9).isEmpty());          // unmoved: nothing to send
        QVERIFY(!tablet.presence("reMarkable", 9, true).isEmpty());   // a new socket: said again
        // At the very end there's no character to point at: the index alone.
        QVERIFY(!QJsonDocument::fromJson(tablet.presence("reMarkable", 14)).object().contains("cursor"));

        // The hub relays the frame to the phone with the tablet's peer added.
        QJsonObject relayed = o;
        relayed["peer"] = "p1";
        QVERIFY(phone.heard(QString::fromUtf8(QJsonDocument(relayed).toJson())));
        QCOMPARE(phone.others(), (QList<OtherCursor>{{"p1", "reMarkable", 9}}));

        // The phone types in front of it: the cursor moves with "world".
        Draft typed = d;
        typed.content = QString::fromUtf8("Oh, Hello 😀 world");
        phone.edit(typed, 2);
        QCOMPARE(phone.others().value(0).position, 13);

        QVERIFY(!phone.heard("not json"));
        QVERIFY(!phone.heard(R"({"type":"changed","peer":"p2"})"));
        QVERIFY(phone.heard(R"({"type":"presence","peer":"p1","gone":true})"));
        QVERIFY(phone.others().isEmpty());
        // A device that only sent an index, past the end, is placed at the end.
        QVERIFY(phone.heard(R"({"type":"presence","peer":"p3","index":99})"));
        QCOMPARE(phone.others(), (QList<OtherCursor>{{"p3", "Another device", 18}}));
    }
};

QTEST_MAIN(DraftHubTest)
#include "drafthub_test.moc"
