#pragma once
#include "net.h"
#include <QObject>
#include <QTcpServer>
#include <QUrlQuery>

// While the tablet shows its sign-in screen, it serves a small page on the network (port 8418).
// From a computer or phone, the person signs in with IndieAuth in their own browser (so passkeys work)
// or pastes an access token. Every request needs the six-digit code shown on the tablet.
class SetupServer : public QObject {
    Q_OBJECT
public:
    SetupServer(Http *http, QObject *parent = nullptr);
    bool start(quint16 port = 8418);
    void stop();
    bool isRunning() const { return m_server.isListening(); }
    quint16 port() const { return m_server.serverPort(); }
    QString code() const { return m_code; }
    // The addresses a browser can use, such as http://10.11.99.1:8418 over USB.
    QStringList addresses() const;
    // The public page that identifies the app to IndieAuth, and the page there that hands the browser back to the tablet.
    QString clientId = "https://www.otso.run/app/";
    QString relayUri = "https://www.otso.run/app/remarkable/";
    void setCode(const QString &code) { m_code = code; }
    // Finds the site's Micropub endpoint and checks the token against it. Used by the page and by the tablet's own form.
    void checkToken(const QString &site, const QString &token, std::function<void(std::optional<Account>, QString token, QString error)> done);
signals:
    void signedIn(const Account &account, const QString &token);
    void status(const QString &message);
private:
    struct Request { QByteArray method, path, body; QMap<QByteArray, QByteArray> headers; QUrlQuery query; };
    void handle(QTcpSocket *socket, const Request &req);
    void reply(QTcpSocket *socket, int status, const QString &html, const QByteArray &location = {});
    QString page(const QString &title, const QString &body) const;
    QString form(const QString &error = {}) const;
    bool codeMatches(const QString &given);
    void tokenSignIn(QTcpSocket *socket, const QString &site, const QString &token);
    QTcpServer m_server;
    Http *m_http;
    QString m_code;
    std::optional<IndieAuth::Pending> m_pending;
    int m_failures = 0;
};
