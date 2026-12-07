#pragma once
#include <QJsonArray>
#include <QJsonObject>
#include <QMap>
#include <QTcpServer>
#include <QUrl>

// A made-up Micropub site on 127.0.0.1 for tests. No real accounts, tokens or posts.
class FakeSite : public QObject {
    Q_OBJECT
public:
    struct Request { QByteArray method, path, query, contentType, auth, body; };
    explicit FakeSite(QObject *parent = nullptr);
    bool start();
    void stop() { m_server.close(); }
    QUrl url(const QString &path = "/") const;
    QList<Request> requests;
    QList<Request> posts() const; // POSTs to /micropub
    // Behaviour switches.
    int failStatus = 0;            // answer POST /micropub with this status
    QByteArray failBody;
    bool listing = true;           // q=source list supported
    bool mediaEndpoint = true;
    bool dropConnection = false;   // close the socket without answering a POST
    QString token = "fixture-token";
    QJsonArray items;              // posts for q=source
    int created = 0;
private:
    void handle(QTcpSocket *s, const Request &r);
    void send(QTcpSocket *s, int status, const QByteArray &body, const QByteArray &type = "application/json", const QByteArray &extra = {});
    QTcpServer m_server;
};
