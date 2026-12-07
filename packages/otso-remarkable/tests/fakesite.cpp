#include "fakesite.h"
#include <QJsonDocument>
#include <QTcpSocket>
#include <QUrlQuery>

FakeSite::FakeSite(QObject *parent) : QObject(parent) {
    for (int i = 0; i < 5; ++i) {
        items.append(QJsonObject{{"type", QJsonArray{"h-entry"}}, {"properties", QJsonObject{
            {"url", QJsonArray{QString("https://example.com/posts/%1").arg(i)}},
            {"content", QJsonArray{QString("Post number %1").arg(i)}},
            {"published", QJsonArray{QString("2026-11-%1T09:00:00Z").arg(20 - i)}}}}});
    }
    connect(&m_server, &QTcpServer::newConnection, this, [this] {
        while (QTcpSocket *s = m_server.nextPendingConnection()) {
            auto *buf = new QByteArray;
            connect(s, &QTcpSocket::disconnected, s, [s, buf] { delete buf; s->deleteLater(); });
            connect(s, &QTcpSocket::readyRead, s, [this, s, buf] {
                buf->append(s->readAll());
                const int end = buf->indexOf("\r\n\r\n");
                if (end < 0) return;
                Request r;
                const QList<QByteArray> lines = buf->left(end).split('\n');
                const QList<QByteArray> first = lines[0].trimmed().split(' ');
                r.method = first.value(0);
                const QByteArray target = first.value(1);
                r.path = target.split('?').value(0);
                r.query = target.contains('?') ? target.mid(target.indexOf('?') + 1) : QByteArray();
                int length = 0;
                for (const QByteArray &l : lines) {
                    const QByteArray lower = l.toLower();
                    if (lower.startsWith("content-length:")) length = l.mid(15).trimmed().toInt();
                    if (lower.startsWith("content-type:")) r.contentType = l.mid(13).trimmed();
                    if (lower.startsWith("authorization:")) r.auth = l.mid(14).trimmed();
                }
                if (buf->size() < end + 4 + length) return;
                r.body = buf->mid(end + 4, length);
                buf->clear();
                requests << r;
                handle(s, r);
            });
        }
    });
}

bool FakeSite::start() { return m_server.listen(QHostAddress::LocalHost, 0); }
QUrl FakeSite::url(const QString &path) const { return QUrl(QString("http://127.0.0.1:%1%2").arg(m_server.serverPort()).arg(path)); }

QList<FakeSite::Request> FakeSite::posts() const {
    QList<Request> out;
    for (const Request &r : requests) if (r.method == "POST" && r.path == "/micropub") out << r;
    return out;
}

void FakeSite::send(QTcpSocket *s, int status, const QByteArray &body, const QByteArray &type, const QByteArray &extra) {
    s->write("HTTP/1.1 " + QByteArray::number(status) + " X\r\nContent-Type: " + type + "\r\nContent-Length: " + QByteArray::number(body.size()) +
             "\r\nConnection: close\r\n" + extra + "\r\n" + body);
    s->disconnectFromHost();
}

void FakeSite::handle(QTcpSocket *s, const Request &r) {
    const QUrlQuery q(QString::fromLatin1(r.query));
    const QByteArray base = url("").toString().toLatin1();
    if (r.path == "/" && r.method == "GET") {
        send(s, 200, "<html><head><link rel=micropub href='/micropub'><link rel=authorization_endpoint href='/auth'>"
                     "<link rel=token_endpoint href='/token'><link rel=alternate type=application/feed+json href='/feed.json'></head></html>", "text/html");
        return;
    }
    if (r.path == "/feed.json") {
        send(s, 200, R"({"items":[{"url":"https://example.com/feed/1","content_text":"From the feed","date_published":"2026-11-01T10:00:00Z"}]})");
        return;
    }
    if (r.path == "/token" && r.method == "POST") {
        send(s, 200, QJsonDocument(QJsonObject{{"access_token", token}, {"token_type", "Bearer"}, {"me", url("/").toString()}, {"scope", "create update delete media"}}).toJson());
        return;
    }
    if (r.auth != "Bearer " + token.toLatin1()) { send(s, 401, R"({"error":"unauthorized"})"); return; }
    if (r.path == "/media" && r.method == "POST") {
        send(s, 201, "", "text/plain", "Location: " + base + "/media/drawing.png\r\n");
        return;
    }
    if (r.path == "/micropub" && r.method == "GET") {
        const QString qq = q.queryItemValue("q");
        if (qq == "config") {
            QJsonObject c{{"syndicate-to", QJsonArray{QJsonObject{{"uid", "https://bsky.app/profile/example.com"}, {"name", "Bluesky"}},
                                                      QJsonObject{{"uid", "https://social.example/@me"}, {"name", "Mastodon"}}}},
                          {"syndication-thread", QJsonObject{{"property", "syndication-thread"}, {"max-posts", 5}, {"link-placeholder", "{link}"}}}};
            if (mediaEndpoint) c["media-endpoint"] = QString::fromLatin1(base + "/media");
            send(s, 200, QJsonDocument(c).toJson());
            return;
        }
        if (qq == "source" && q.hasQueryItem("url")) {
            const QString u = q.queryItemValue("url", QUrl::FullyDecoded);
            for (const QJsonValue &v : items)
                if (v.toObject()["properties"].toObject()["url"].toArray().first().toString() == u) { send(s, 200, QJsonDocument(v.toObject()).toJson()); return; }
            send(s, 404, R"({"error":"not_found"})");
            return;
        }
        if (qq == "source") {
            if (!listing) { send(s, 400, R"({"error":"invalid_request"})"); return; }
            const int limit = q.queryItemValue("limit").toInt();
            const int start = q.queryItemValue("after").toInt();
            QJsonArray page;
            for (int i = start; i < items.size() && page.size() < limit; ++i) page.append(items[i]);
            QJsonObject o{{"items", page}};
            if (start + page.size() < items.size()) o["paging"] = QJsonObject{{"after", QString::number(start + page.size())}};
            send(s, 200, QJsonDocument(o).toJson());
            return;
        }
        send(s, 200, "{}");
        return;
    }
    if (r.path == "/micropub" && r.method == "POST") {
        if (dropConnection) { s->abort(); return; }
        if (failStatus) { send(s, failStatus, failBody); return; }
        ++created;
        send(s, 201, "", "text/plain", "Location: https://example.com/posts/new-" + QByteArray::number(created) + "\r\n");
        return;
    }
    send(s, 404, "{}");
}
