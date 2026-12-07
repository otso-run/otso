#include "fakesite.h"
#include "outbox.h"
#include <QTemporaryDir>
#include <QtTest>

class OutboxTest : public QObject {
    Q_OBJECT
    QTemporaryDir dir;
    FakeSite site;
    Http http;
    Account account() const {
        Account a; a.me = site.url("/"); a.micropub = site.url("/micropub"); a.scope = "create update delete media"; return a;
    }
private slots:
    void initTestCase() { qputenv("OTSO_ALLOW_LOCAL_HTTP", "1"); QVERIFY(site.start()); }
    void publishesAndUploadsDrawingFirst() {
        Store store(dir.filePath("a"));
        Outbox box(&store, &http);
        ServerConfig config; config.mediaEndpoint = site.url("/media");
        box.setConfig(config);
        box.setAccount(account(), "fixture-token");
        QFile f(store.mediaDir() + "/drawing.png"); QVERIFY(f.open(QIODevice::WriteOnly)); f.write("PNG"); f.close();
        Draft d(PostKind::Photo); d.content = "A sketch"; d.attachments << Attachment::make(f.fileName(), "image/png", "Lines");
        store.saveDraft(d);
        QSignalSpy published(&box, &Outbox::published);
        box.enqueuePublish(d);
        QTRY_COMPARE(published.count(), 1);
        QVERIFY(store.drafts().isEmpty());
        QCOMPARE(box.pendingCount(), 0);
        QVERIFY(!QFile::exists(f.fileName()));
        const QByteArray body = site.posts().last().body;
        QVERIFY(body.contains("/media/drawing.png"));
        QVERIFY(body.contains("\"alt\":\"Lines\""));
    }
    void keepsPostsWhileOfflineAndSendsLater() {
        Store store(dir.filePath("b"));
        Outbox box(&store, &http);
        Account offline = account();
        offline.micropub = QUrl("http://127.0.0.1:9/micropub"); // nothing listens here
        box.setAccount(offline, "fixture-token");
        Draft d(PostKind::Note); d.content = "Written on the train";
        box.enqueuePublish(d);
        QTRY_VERIFY(!box.busy() && box.items().value(0).attempts == 1);
        QCOMPARE(box.items()[0].status, QString("queued"));
        QVERIFY(box.items()[0].nextTry.isValid());
        // The queue survives a restart.
        Outbox again(&store, &http);
        QCOMPARE(again.items().size(), 1);
        again.setAccount(account(), "fixture-token");
        QSignalSpy published(&again, &Outbox::published);
        again.process(true);
        QTRY_COMPARE(published.count(), 1);
        QCOMPARE(again.pendingCount(), 0);
    }
    void refusedPostsWaitForChanges() {
        Store store(dir.filePath("c"));
        Outbox box(&store, &http);
        box.setAccount(account(), "fixture-token");
        site.failStatus = 400; site.failBody = R"({"error_description":"Slug taken"})";
        Draft d(PostKind::Note); d.content = "x";
        box.enqueuePublish(d);
        QTRY_COMPARE(box.items().value(0).status, QString("failed"));
        QVERIFY(box.items()[0].error.contains("Slug taken"));
        site.failStatus = 0;
        box.returnToDrafts(d.id);
        QCOMPARE(box.pendingCount(), 0);
        QCOMPARE(store.drafts().size(), 1);
    }
    void droppedConnectionIsHeldNotResent() {
        Store store(dir.filePath("d"));
        Outbox box(&store, &http);
        box.setAccount(account(), "fixture-token");
        site.dropConnection = true;
        const int before = site.posts().size();
        Draft d(PostKind::Note); d.content = "Maybe sent";
        box.enqueuePublish(d);
        QTRY_COMPARE(box.items().value(0).status, QString("held"));
        site.dropConnection = false;
        QTest::qWait(300);
        QCOMPARE(site.posts().size(), before + 1);
        QSignalSpy published(&box, &Outbox::published);
        box.retry(d.id);
        QTRY_COMPARE(published.count(), 1);
    }
    void queuedDelete() {
        Store store(dir.filePath("e"));
        Outbox box(&store, &http);
        box.setAccount(account(), "fixture-token");
        QSignalSpy deleted(&box, &Outbox::deleted);
        box.enqueueDelete(QUrl("https://example.com/posts/1"), "Post 1");
        QTRY_COMPARE(deleted.count(), 1);
        QVERIFY(site.posts().last().body.contains("\"action\":\"delete\""));
    }
};
QTEST_MAIN(OutboxTest)
#include "outbox_test.moc"
