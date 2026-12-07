#pragma once
#include "model.h"
#include "post.h"
#include "social.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QObject>
#include <QUrlQuery>
#include <functional>

// HTTP for the Micropub client: one request at a time per call, results by callback.
struct Response {
    int status = 0; // 0 when no HTTP response arrived
    QByteArray body;
    QNetworkReply::NetworkError error = QNetworkReply::NoError;
    QString errorString;
    QUrl url;
    QMap<QString, QString> headers; // lower-case names
    QString header(const QString &name) const { return headers.value(name.toLower()); }
    // True when the request surely never reached the server, so sending again can't make a duplicate.
    bool surelyUnsent() const;
};

class Http : public QObject {
    Q_OBJECT
public:
    explicit Http(QObject *parent = nullptr);
    using Done = std::function<void(const Response &)>;
    // `limit` caps the body read (0 = no cap). Authenticated and POST requests only follow same-origin redirects.
    void send(QNetworkRequest request, const QByteArray &verb, const QByteArray &body, Done done, qint64 limit = 0);
    void get(const QUrl &url, Done done, qint64 limit = 0);
    QNetworkAccessManager *manager() { return &m_nam; }
    static bool allowsRedirect(const QUrl &from, const QUrl &to, bool authenticated);
private:
    QNetworkAccessManager m_nam;
};

namespace Net {
// The error for a failed response, or nothing when it succeeded. Matches OtsoKit's messages.
std::optional<OtsoError> check(const Response &r);
QString reason(const QByteArray &body);
QByteArray formEncode(const QList<std::pair<QString, QString>> &pairs);
// https, or http to this computer when OTSO_ALLOW_LOCAL_HTTP=1 (tests and the local fixture only).
bool secure(const QUrl &url);
}

namespace Discovery {
// rel values to URLs from a Link header and <link> tags. Header discovery wins.
QMap<QString, QUrl> parse(const QString &html, const QString &linkHeader, const QUrl &base);
}

struct SignInConfiguration {
    QUrl me, authorizationEndpoint, tokenEndpoint, micropub;
    QString issuer, scopes;
};

namespace IndieAuth {
QString requestedScopes(const std::optional<QStringList> &supported);
void discover(Http *http, const QString &site, std::function<void(std::optional<SignInConfiguration>, QString error)> done);
// PKCE values for one sign-in.
struct Pending {
    SignInConfiguration config;
    QString state, verifier, clientId, redirectUri;
    QUrl authorizeUrl() const;
};
Pending begin(const SignInConfiguration &config, const QString &clientId, const QString &redirectUri);
// Checks the callback's query and returns the code, or fills *error.
QString callbackCode(const QUrlQuery &query, const Pending &pending, QString *error);
void exchange(Http *http, const Pending &pending, const QString &code, std::function<void(std::optional<Account>, QString token, QString error)> done);
}

struct PostPage {
    QList<Post> posts;
    QString after;
};

class MicropubClient {
public:
    MicropubClient(Http *http, const QUrl &endpoint, const QString &token) : m_http(http), m_endpoint(endpoint), m_token(token) {}
    using Fail = std::function<void(const OtsoError &, const Response &)>;
    void query(const QString &q, const QMap<QString, QString> &params, std::function<void(const Response &)> done);
    void configuration(std::function<void(std::optional<ServerConfig>, QString error)> done);
    void upload(const Attachment &a, const QUrl &mediaEndpoint, std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done);
    void create(const Draft &d, const Preferences &prefs, const std::optional<ThreadSupport> &thread, bool formEncoded,
                std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done);
    void update(const Draft &d, const Preferences &prefs, std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done);
    void remove(const QUrl &url, std::function<void(std::optional<OtsoError>, const Response &)> done);
    void source(const QUrl &url, std::function<void(std::optional<Draft>, QString error)> done);
    void post(const QUrl &url, std::function<void(std::optional<Post>)> done);
    void syndicate(const QJsonObject &body, std::function<void(std::optional<OtsoError>, const Response &)> done);
    // One page of q=source. `supported` is false when the server doesn't list posts.
    void posts(int limit, const QString &after, std::function<void(bool supported, PostPage page, QString error)> done);
    QUrl endpoint() const { return m_endpoint; }
private:
    QNetworkRequest request(const QUrl &url) const;
    void postJson(const QJsonObject &body, std::function<void(const Response &)> done);
    QUrl location(const Response &r, QString *error) const;
    Http *m_http;
    QUrl m_endpoint;
    QString m_token;
};

namespace LibrarySync {
struct Result { QList<Post> posts; QString source; bool finished = true; QString error; };
// Every post from Micropub when the server lists them, otherwise recent posts from the site's feed.
void fetch(Http *http, MicropubClient client, const QUrl &me, const QSet<QString> &known,
           std::function<void(const QList<Post> &page)> progress, std::function<void(Result)> done, int maxPages = 200);
}
