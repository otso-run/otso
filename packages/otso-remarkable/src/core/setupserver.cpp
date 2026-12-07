#include "setupserver.h"
#include "json.h"
#include "text.h"
#include <algorithm>
#include <QHostAddress>
#include <QJsonDocument>
#include <QNetworkInterface>
#include <QPointer>
#include <QRandomGenerator>
#include <QTcpSocket>
#include <QUrlQuery>

SetupServer::SetupServer(Http *http, QObject *parent) : QObject(parent), m_http(http) {
    connect(&m_server, &QTcpServer::newConnection, this, [this] {
        while (QTcpSocket *s = m_server.nextPendingConnection()) {
            auto *buffer = new QByteArray;
            connect(s, &QTcpSocket::disconnected, s, [s, buffer] { delete buffer; s->deleteLater(); });
            connect(s, &QTcpSocket::readyRead, s, [this, s, buffer] {
                buffer->append(s->readAll());
                if (buffer->size() > 64 * 1024) { s->abort(); return; }
                const int end = buffer->indexOf("\r\n\r\n");
                if (end < 0) return;
                Request req;
                const QList<QByteArray> lines = buffer->left(end).split('\n');
                const QList<QByteArray> first = lines.value(0).trimmed().split(' ');
                req.method = first.value(0);
                const QUrl target(QString::fromLatin1(first.value(1)));
                req.path = target.path().toLatin1();
                req.query = QUrlQuery(target);
                for (int i = 1; i < lines.size(); ++i) {
                    const int colon = lines[i].indexOf(':');
                    if (colon > 0) req.headers[lines[i].left(colon).trimmed().toLower()] = lines[i].mid(colon + 1).trimmed();
                }
                const int length = req.headers.value("content-length").toInt();
                if (buffer->size() < end + 4 + length) return;
                req.body = buffer->mid(end + 4, length);
                buffer->clear();
                handle(s, req);
            });
        }
    });
}

bool SetupServer::start(quint16 port) {
    if (m_code.isEmpty()) m_code = QString::number(QRandomGenerator::system()->bounded(100000, 1000000));
    m_failures = 0;
    return m_server.isListening() || m_server.listen(QHostAddress::Any, port);
}

void SetupServer::stop() { m_server.close(); m_pending.reset(); }

QStringList SetupServer::addresses() const {
    QStringList out;
    for (const QHostAddress &a : QNetworkInterface::allAddresses()) {
        if (a.protocol() != QAbstractSocket::IPv4Protocol || a.isLoopback()) continue;
        out << QString("http://%1:%2").arg(a.toString()).arg(port());
    }
    // USB first: it is the same on every reMarkable.
    std::sort(out.begin(), out.end(), [](const QString &x, const QString &y) { return x.contains("10.11.99.1") > y.contains("10.11.99.1"); });
    return out;
}

bool SetupServer::codeMatches(const QString &given) {
    // Too many wrong codes and a new one is needed, so it can't be guessed.
    if (m_failures >= 5) return false;
    if (given.trimmed() == m_code) return true;
    ++m_failures;
    if (m_failures >= 5) emit status("Too many wrong codes. Leave sign-in and come back for a new one.");
    return false;
}

QString SetupServer::page(const QString &title, const QString &body) const {
    return "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
           "<title>" + HTML::escape(title) + "</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:34em;margin:2em auto;padding:0 1em;color:#111}"
           "input{font:inherit;padding:.4em;width:100%;box-sizing:border-box;margin:.2em 0 1em}button{font:inherit;padding:.5em 1.2em}"
           "fieldset{border:1px solid #999;margin:1.5em 0;padding:1em}.error{color:#a00}code{font-size:1.1em}</style></head><body>"
           "<h1>" + HTML::escape(title) + "</h1>" + body + "</body></html>";
}

QString SetupServer::form(const QString &error) const {
    QString body;
    if (!error.isEmpty()) body += "<p class=error>" + HTML::escape(error) + "</p>";
    body += "<p>Sign your reMarkable in to your website. Enter the code shown on the tablet.</p>"
            "<form method=post action=/start><fieldset><legend>Sign in with your website</legend>"
            "<label>Code on the tablet<input name=code inputmode=numeric autocomplete=off required></label>"
            "<label>Your website<input name=site placeholder=example.com autocomplete=url required></label>"
            "<button>Sign In</button></fieldset></form>"
            "<form method=post action=/token><fieldset><legend>Or use an access token</legend>"
            "<label>Code on the tablet<input name=code inputmode=numeric autocomplete=off required></label>"
            "<label>Your website<input name=site placeholder=example.com autocomplete=url required></label>"
            "<label>Access token<input name=token type=password autocomplete=off required></label>"
            "<button>Use Token</button></fieldset></form>";
    return page("Otso for reMarkable", body);
}

void SetupServer::reply(QTcpSocket *socket, int status, const QString &html, const QByteArray &location) {
    if (!socket) return;
    const QByteArray body = html.toUtf8();
    const QByteArray reason = status == 200 ? "OK" : status == 302 ? "Found" : status == 404 ? "Not Found" : status == 403 ? "Forbidden" : "Bad Request";
    QByteArray head = "HTTP/1.1 " + QByteArray::number(status) + " " + reason + "\r\n"
                      "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                      "X-Frame-Options: DENY\r\nConnection: close\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\n";
    if (!location.isEmpty()) head += "Location: " + location + "\r\n";
    socket->write(head + "\r\n" + body);
    socket->disconnectFromHost();
}

void SetupServer::handle(QTcpSocket *socket, const Request &req) {
    QPointer<QTcpSocket> s(socket);
    const QUrlQuery form(QString::fromUtf8(req.body).replace('+', ' '));
    auto field = [&](const QString &k) { return form.queryItemValue(k, QUrl::FullyDecoded).trimmed(); };
    if (req.method == "GET" && req.path == "/") { reply(s, 200, this->form()); return; }
    if (req.method == "POST" && req.path == "/token") {
        if (!codeMatches(field("code"))) { reply(s, 403, this->form("That code doesn't match the one on the tablet.")); return; }
        tokenSignIn(s, field("site"), field("token"));
        return;
    }
    if (req.method == "POST" && req.path == "/start") {
        if (!codeMatches(field("code"))) { reply(s, 403, this->form("That code doesn't match the one on the tablet.")); return; }
        // The relay page on otso.run sends the browser back to the address it used to reach the tablet.
        const QString host = QString::fromLatin1(req.headers.value("host"));
        emit status("Finding your site's sign-in…");
        IndieAuth::discover(m_http, field("site"), [this, s, host](std::optional<SignInConfiguration> config, QString error) {
            if (!config) { reply(s, 400, this->form(error)); emit status(error); return; }
            m_pending = IndieAuth::begin(*config, clientId, relayUri);
            m_pending->state += "~" + host;
            emit status("Continue in your browser.");
            reply(s, 302, page("Signing in", "<p><a href='" + HTML::escape(m_pending->authorizeUrl().toString()) + "'>Continue to your website</a></p>"),
                  m_pending->authorizeUrl().toEncoded());
        });
        return;
    }
    if (req.method == "GET" && req.path == "/callback") {
        if (!m_pending) { reply(s, 400, this->form("Start signing in again.")); return; }
        QString error;
        const QString code = IndieAuth::callbackCode(req.query, *m_pending, &error);
        if (code.isEmpty()) { reply(s, 400, this->form(error)); emit status(error); return; }
        const IndieAuth::Pending pending = *m_pending;
        m_pending.reset();
        emit status("Getting a token from your site…");
        IndieAuth::exchange(m_http, pending, code, [this, s](std::optional<Account> account, QString token, QString error) {
            if (!account) { reply(s, 400, this->form(error)); emit status(error); return; }
            reply(s, 200, page("Signed in", "<p>Your reMarkable is signed in to <b>" + HTML::escape(account->me.host()) + "</b>. You can close this page.</p>"));
            emit signedIn(*account, token);
        });
        return;
    }
    reply(s, 404, page("Not found", "<p><a href=/>Sign in</a></p>"));
}

void SetupServer::tokenSignIn(QTcpSocket *socket, const QString &site, const QString &token) {
    QPointer<QTcpSocket> s(socket);
    checkToken(site, token, [this, s](std::optional<Account> account, QString token, QString error) {
        if (!account) { reply(s, 400, form(error)); return; }
        reply(s, 200, page("Signed in", "<p>Your reMarkable is signed in to <b>" + HTML::escape(account->me.host()) + "</b>. You can close this page.</p>"));
        emit signedIn(*account, token);
    });
}

void SetupServer::checkToken(const QString &site, const QString &token, std::function<void(std::optional<Account>, QString, QString)> done) {
    QString err;
    const auto me = WebURL::site(site, &err);
    const QString t = token.trimmed();
    if (!me || t.isEmpty()) { done(std::nullopt, {}, t.isEmpty() ? "Paste a token." : err); return; }
    if (!Net::secure(*me)) { done(std::nullopt, {}, "Token sign-in needs an https site."); return; }
    emit status("Checking the token…");
    m_http->get(*me, [this, me, t, done](const Response &r) {
        if (auto e = Net::check(r)) { emit status(e->message); done(std::nullopt, {}, e->message); return; }
        const auto links = Discovery::parse(QString::fromUtf8(r.body), r.header("link"), r.url.isEmpty() ? *me : r.url);
        const QUrl endpoint = links.value("micropub");
        if (endpoint.isEmpty() || !Net::secure(endpoint)) { done(std::nullopt, {}, "No Micropub endpoint found on this site."); return; }
        Account account;
        account.me = *me; account.micropub = endpoint; account.tokenEndpoint = links.value("token_endpoint");
        account.scope = "create update delete media draft";
        // q=config proves the token works before it is kept.
        MicropubClient(m_http, endpoint, t).configuration([this, account, t, done](std::optional<ServerConfig> config, QString error) {
            if (!config) { emit status(error); done(std::nullopt, {}, error); return; }
            emit status("Signed in.");
            done(account, t, {});
        });
    });
}
