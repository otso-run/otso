#include "fakesite.h"
#include "setupserver.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QSignalSpy>
#include <QTcpSocket>
#include <QtTest>

class SetupTest : public QObject {
    Q_OBJECT
    FakeSite site;
    Http http;
    QNetworkAccessManager nam;
    QByteArray post(const QUrl &url, const QByteArray &form, int *status = nullptr, QByteArray *location = nullptr) {
        QNetworkRequest req(url);
        req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
        req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
        QNetworkReply *r = nam.post(req, form);
        QSignalSpy done(r, &QNetworkReply::finished);
        done.wait(5000);
        if (status) *status = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        if (location) *location = r->rawHeader("Location");
        r->deleteLater();
        return r->readAll();
    }
private slots:
    void initTestCase() { qputenv("OTSO_ALLOW_LOCAL_HTTP", "1"); QVERIFY(site.start()); }
    void tokenSignInNeedsTheCode() {
        SetupServer server(&http);
        QVERIFY(server.start(0));
        QSignalSpy signedIn(&server, &SetupServer::signedIn);
        const QUrl base(QString("http://127.0.0.1:%1").arg(server.port()));
        int status = 0;
        const QByteArray site64 = QUrl::toPercentEncoding(site.url("/").toString());
        post(base.resolved(QUrl("/token")), "code=000000&site=" + site64 + "&token=fixture-token", &status);
        QCOMPARE(status, 403);
        QCOMPARE(signedIn.count(), 0);
        const QByteArray page = post(base.resolved(QUrl("/token")), "code=" + server.code().toLatin1() + "&site=" + site64 + "&token=fixture-token", &status);
        QCOMPARE(status, 200);
        QVERIFY(page.contains("signed in"));
        QCOMPARE(signedIn.count(), 1);
        QCOMPARE(signedIn[0][1].toString(), QString("fixture-token"));
    }
    void indieAuthRedirectsAndCompletes() {
        SetupServer server(&http);
        QVERIFY(server.start(0));
        QSignalSpy signedIn(&server, &SetupServer::signedIn);
        const QUrl base(QString("http://127.0.0.1:%1").arg(server.port()));
        int status = 0;
        QByteArray location;
        post(base.resolved(QUrl("/start")), "code=" + server.code().toLatin1() + "&site=" + QUrl::toPercentEncoding(site.url("/").toString()), &status, &location);
        QCOMPARE(status, 302);
        const QUrlQuery q(QUrl::fromEncoded(location));
        QVERIFY(q.queryItemValue("state").endsWith(QString("~127.0.0.1:%1").arg(server.port())));
        QCOMPARE(q.queryItemValue("redirect_uri", QUrl::FullyDecoded), QString("https://www.otso.run/app/remarkable/"));
        // The relay page on otso.run would now send the browser here.
        // As a browser sends it: the "~" percent-encoded, which QUrl would otherwise normalise away.
        const QString state = q.queryItemValue("state", QUrl::FullyDecoded);
        QTcpSocket raw;
        raw.connectToHost(QHostAddress::LocalHost, server.port());
        QVERIFY(raw.waitForConnected(3000));
        raw.write("GET /callback?code=abc&state=" + QUrl::toPercentEncoding(state, "", "~") + " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        QVERIFY(QUrl::toPercentEncoding(state, "", "~").contains("%7E"));
        QTRY_COMPARE(signedIn.count(), 1);
    }
    void tooManyWrongCodesLocksOut() {
        SetupServer server(&http);
        QVERIFY(server.start(0));
        const QUrl base(QString("http://127.0.0.1:%1").arg(server.port()));
        int status = 0;
        for (int i = 0; i < 5; ++i) post(base.resolved(QUrl("/token")), "code=1&site=example.com&token=x", &status);
        post(base.resolved(QUrl("/token")), "code=" + server.code().toLatin1() + "&site=example.com&token=x", &status);
        QCOMPARE(status, 403);
    }
};
QTEST_MAIN(SetupTest)
#include "setup_test.moc"
