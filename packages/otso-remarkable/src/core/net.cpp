#include "net.h"
#include "json.h"
#include "payload.h"
#include <QCryptographicHash>
#include <QFile>
#include <QHttpMultiPart>
#include <QJsonDocument>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <QSet>
#include <QUrlQuery>
#include <memory>

bool Response::surelyUnsent() const {
    if (status > 0) return false;
    switch (error) {
    case QNetworkReply::ConnectionRefusedError:
    case QNetworkReply::HostNotFoundError:
    case QNetworkReply::TemporaryNetworkFailureError:
    case QNetworkReply::NetworkSessionFailedError:
    case QNetworkReply::ProxyConnectionRefusedError:
    case QNetworkReply::ProxyNotFoundError:
    case QNetworkReply::SslHandshakeFailedError:
        return true;
    default:
        return false;
    }
}

Http::Http(QObject *parent) : QObject(parent) {}

bool Http::allowsRedirect(const QUrl &from, const QUrl &to, bool authenticated) {
    const QString scheme = to.scheme();
    if (scheme != "https" && scheme != "http") return false;
    if (from.scheme() == "https" && scheme != "https") return false;
    if (authenticated) return from.scheme() == to.scheme() && from.host() == to.host() && from.port() == to.port();
    return true;
}

void Http::send(QNetworkRequest request, const QByteArray &verb, const QByteArray &body, Done done, qint64 limit) {
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::UserVerifiedRedirectPolicy);
    if (request.transferTimeout() == 0) request.setTransferTimeout(60000);
    const bool authenticated = request.hasRawHeader("Authorization") || verb == "POST";
    QNetworkReply *reply = m_nam.sendCustomRequest(request, verb, body);
    const QUrl original = request.url();
    connect(reply, &QNetworkReply::redirected, reply, [reply, original, authenticated](const QUrl &to) {
        if (allowsRedirect(original, original.resolved(to), authenticated)) emit reply->redirectAllowed();
        else reply->abort();
    });
    auto buffer = std::make_shared<QByteArray>();
    if (limit > 0) {
        connect(reply, &QNetworkReply::readyRead, reply, [reply, buffer, limit] {
            buffer->append(reply->readAll());
            if (buffer->size() >= limit) reply->abort();
        });
    }
    connect(reply, &QNetworkReply::finished, this, [reply, buffer, limit, done] {
        Response r;
        r.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        r.body = limit > 0 ? (buffer->append(reply->readAll()), buffer->left(limit)) : reply->readAll();
        r.error = reply->error();
        r.errorString = reply->errorString();
        r.url = reply->url();
        for (const auto &pair : reply->rawHeaderPairs()) r.headers[QString::fromLatin1(pair.first).toLower()] = QString::fromUtf8(pair.second);
        reply->deleteLater();
        done(r);
    });
}

void Http::get(const QUrl &url, Done done, qint64 limit) {
    QNetworkRequest req(url);
    req.setTransferTimeout(20000);
    send(req, "GET", {}, done, limit);
}

namespace Net {
QString reason(const QByteArray &body) {
    const QJsonObject o = QJsonDocument::fromJson(body).object();
    QString text = (o["error_description"].isString() ? o["error_description"] : o["error"]).toString().trimmed();
    if (text.isEmpty()) return {};
    text = text.left(300);
    return QString(".!?").contains(text.back()) ? text : text + ".";
}

std::optional<OtsoError> check(const Response &r) {
    if (r.status == 0) {
        return OtsoError{r.surelyUnsent() ? QString::fromUtf8("Couldn’t reach your site. It will be sent when the tablet is back online.")
                                          : QString::fromUtf8("The connection dropped before your site answered: ") + r.errorString, 0};
    }
    if (r.status >= 200 && r.status < 300) return std::nullopt;
    const bool auth = r.status == 401 || r.status == 403;
    const QString advice = auth ? "Check your sign-in and granted permissions." : "Your draft is safe. Check the site before retrying.";
    if (!auth) {
        const QString why = reason(r.body);
        if (!why.isEmpty()) return OtsoError{QString("Your site returned HTTP %1: %2 %3").arg(r.status).arg(why, advice), r.status};
    }
    return OtsoError{QString("Your site returned HTTP %1. %2").arg(r.status).arg(advice), r.status};
}

bool secure(const QUrl &url) {
    if (url.scheme() == "https") return true;
    static const bool local = qEnvironmentVariable("OTSO_ALLOW_LOCAL_HTTP") == "1";
    return local && url.scheme() == "http" && (url.host() == "127.0.0.1" || url.host() == "localhost");
}

QByteArray formEncode(const QList<std::pair<QString, QString>> &pairs) {
    QByteArrayList parts;
    for (const auto &[k, v] : pairs) parts << QUrl::toPercentEncoding(k, "-._~") + "=" + QUrl::toPercentEncoding(v, "-._~");
    return parts.join('&');
}
}

// MARK: Discovery

namespace Discovery {
static QStringList splitHeader(const QString &value, QChar separator) {
    QStringList parts;
    QString current;
    QChar quote;
    bool escaped = false, angle = false;
    for (QChar c : value) {
        if (escaped) { escaped = false; current += c; continue; }
        if (!quote.isNull()) {
            current += c;
            if (c == '\\') escaped = true;
            else if (c == quote) quote = QChar();
            continue;
        }
        if (c == '"' || c == '\'') quote = c;
        else if (c == '<') angle = true;
        else if (c == '>') angle = false;
        if (c == separator && !angle) { parts << current; current.clear(); }
        else current += c;
    }
    parts << current;
    return parts;
}

QMap<QString, QUrl> parse(const QString &html, const QString &linkHeader, const QUrl &base) {
    QMap<QString, QUrl> result;
    auto insert = [&](QString href, const QString &rel) {
        href.replace("&amp;", "&").replace("&#38;", "&");
        const QUrl url = base.resolved(QUrl(href));
        if (url.scheme().toLower() != "http" && url.scheme().toLower() != "https") return;
        for (const QString &key : rel.toLower().split(QRegularExpression("\\s+"), Qt::SkipEmptyParts))
            if (!result.contains(key)) result[key] = url;
    };
    static const QRegularExpression linkRe("^\\s*<([^>]+)>(.*)$", QRegularExpression::DotMatchesEverythingOption);
    static const QRegularExpression relRe("^\\s*rel\\s*=\\s*(?:\"([^\"]+)\"|'([^']+)'|([^\\s]+))\\s*$", QRegularExpression::CaseInsensitiveOption);
    for (const QString &segment : splitHeader(linkHeader, ',')) {
        const auto link = linkRe.match(segment);
        if (!link.hasMatch()) continue;
        for (const QString &param : splitHeader(link.captured(2), ';')) {
            const auto rel = relRe.match(param);
            if (!rel.hasMatch()) continue;
            QString value;
            for (int i = 1; i <= 3 && value.isEmpty(); ++i) value = rel.captured(i);
            insert(link.captured(1), value);
        }
    }
    QString clean = html;
    clean.remove(QRegularExpression("<!--[\\s\\S]*?-->"));
    auto tags = QRegularExpression("<link\\b[^>]*>", QRegularExpression::CaseInsensitiveOption).globalMatch(clean);
    static const QRegularExpression attrRe("([\\w-]+)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))");
    while (tags.hasNext()) {
        const QString tag = tags.next().captured(0);
        QMap<QString, QString> attrs;
        auto it = attrRe.globalMatch(tag);
        while (it.hasNext()) {
            const auto m = it.next();
            QString v;
            for (int i = 2; i <= 4 && v.isEmpty(); ++i) v = m.captured(i);
            attrs[m.captured(1).toLower()] = v;
        }
        if (attrs.contains("href") && attrs.contains("rel")) insert(attrs["href"], attrs["rel"]);
    }
    return result;
}
}

// MARK: IndieAuth

namespace IndieAuth {
QString requestedScopes(const std::optional<QStringList> &supported) {
    const QStringList base{"create", "update", "media"};
    if (!supported) return base.join(' ');
    QStringList out;
    for (const QString &s : base + QStringList{"draft", "delete"}) if (supported->contains(s)) out << s;
    return out.join(' ');
}

void discover(Http *http, const QString &site, std::function<void(std::optional<SignInConfiguration>, QString)> done) {
    QString err;
    const auto input = WebURL::site(site, &err);
    if (!input) { done(std::nullopt, err); return; }
    http->get(*input, [http, input, done](const Response &r) {
        if (auto e = Net::check(r)) { done(std::nullopt, e->message); return; }
        const QUrl me = WebURL::site(r.url.isEmpty() ? input->toString() : r.url.toString()).value_or(*input);
        const auto links = Discovery::parse(QString::fromUtf8(r.body), r.header("link"), me);
        auto config = std::make_shared<SignInConfiguration>();
        config->me = me;
        config->authorizationEndpoint = links.value("authorization_endpoint");
        config->tokenEndpoint = links.value("token_endpoint");
        config->micropub = links.value("micropub");
        config->scopes = requestedScopes(std::nullopt);
        auto finish = [config, done] {
            if (config->authorizationEndpoint.isEmpty() || config->tokenEndpoint.isEmpty() || config->micropub.isEmpty()) {
                done(std::nullopt, "Your site must advertise IndieAuth sign-in and token endpoints and a Micropub endpoint."); return;
            }
            if (!Net::secure(config->authorizationEndpoint) || !Net::secure(config->tokenEndpoint) || !Net::secure(config->micropub)) {
                done(std::nullopt, "Sign-in requires HTTPS endpoints."); return;
            }
            done(*config, {});
        };
        const QUrl metadata = links.value("indieauth-metadata");
        if (metadata.isEmpty()) { finish(); return; }
        if (!Net::secure(metadata)) { done(std::nullopt, "Sign-in metadata must use HTTPS."); return; }
        http->get(metadata, [config, metadata, finish, done](const Response &m) {
            if (auto e = Net::check(m)) { done(std::nullopt, e->message); return; }
            const QJsonObject o = QJsonDocument::fromJson(m.body).object();
            if (o.isEmpty()) { done(std::nullopt, "Your site returned invalid sign-in metadata."); return; }
            config->issuer = o["issuer"].toString();
            const QUrl issuer(config->issuer);
            if (!Net::secure(issuer) || issuer.host() != metadata.host() || issuer.port() != metadata.port() || issuer.hasQuery()
                || issuer.hasFragment() || !metadata.path().startsWith(issuer.path())) {
                done(std::nullopt, "The discovered authorization server metadata has an invalid issuer."); return;
            }
            if (o["scopes_supported"].isArray()) config->scopes = requestedScopes(J::stringList(o["scopes_supported"]));
            if (auto u = WebURL::parse(o["authorization_endpoint"].toString())) config->authorizationEndpoint = *u;
            if (auto u = WebURL::parse(o["token_endpoint"].toString())) config->tokenEndpoint = *u;
            finish();
        });
    });
}

static QString randomToken(int bytes) {
    QByteArray b(bytes, 0);
    QRandomGenerator::system()->generate(reinterpret_cast<quint32 *>(b.data()), reinterpret_cast<quint32 *>(b.data() + bytes));
    return QString::fromLatin1(b.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
}

Pending begin(const SignInConfiguration &config, const QString &clientId, const QString &redirectUri) {
    Pending p;
    p.config = config; p.clientId = clientId; p.redirectUri = redirectUri;
    p.state = randomToken(32); p.verifier = randomToken(48);
    return p;
}

QUrl Pending::authorizeUrl() const {
    const QByteArray challenge = QCryptographicHash::hash(verifier.toLatin1(), QCryptographicHash::Sha256).toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
    QUrl url = config.authorizationEndpoint;
    QUrlQuery q(url);
    q.addQueryItem("me", config.me.toString());
    q.addQueryItem("client_id", clientId);
    q.addQueryItem("redirect_uri", redirectUri);
    q.addQueryItem("state", state);
    q.addQueryItem("response_type", "code");
    q.addQueryItem("scope", config.scopes);
    q.addQueryItem("code_challenge", QString::fromLatin1(challenge));
    q.addQueryItem("code_challenge_method", "S256");
    url.setQuery(q);
    return url;
}

QString callbackCode(const QUrlQuery &query, const Pending &pending, QString *error) {
    auto fail = [&](const QString &m) { if (error) *error = m; return QString(); };
    QSet<QString> names;
    for (const auto &item : query.queryItems()) {
        if (names.contains(item.first)) return fail("Sign-in returned duplicate parameters.");
        names.insert(item.first);
    }
    // Fully decoded: browsers and sites send the "~" before the tablet's address as %7E.
    if (query.queryItemValue("state", QUrl::FullyDecoded) != pending.state) return fail("Sign-in state did not match. Please try again.");
    if (!pending.config.issuer.isEmpty() && query.queryItemValue("iss", QUrl::FullyDecoded) != pending.config.issuer)
        return fail("Sign-in returned an unexpected authorization server.");
    if (query.hasQueryItem("error")) return fail("Your site declined sign-in.");
    const QString code = query.queryItemValue("code", QUrl::FullyDecoded);
    if (code.isEmpty()) return fail("Sign-in returned no authorization code.");
    return code;
}

void exchange(Http *http, const Pending &pending, const QString &code, std::function<void(std::optional<Account>, QString, QString)> done) {
    QNetworkRequest req(pending.config.tokenEndpoint);
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
    req.setRawHeader("Accept", "application/json");
    const QByteArray body = Net::formEncode({{"client_id", pending.clientId}, {"code", code}, {"code_verifier", pending.verifier},
                                             {"grant_type", "authorization_code"}, {"me", pending.config.me.toString()}, {"redirect_uri", pending.redirectUri}});
    http->send(req, "POST", body, [http, pending, done](const Response &r) {
        if (auto e = Net::check(r)) { done(std::nullopt, {}, e->message); return; }
        QMap<QString, QString> values;
        const QJsonObject o = QJsonDocument::fromJson(r.body).object();
        if (!o.isEmpty()) { for (auto it = o.begin(); it != o.end(); ++it) if (it.value().isString()) values[it.key()] = it.value().toString(); }
        else for (const auto &item : QUrlQuery(QString::fromUtf8(r.body)).queryItems(QUrl::FullyDecoded)) values.insert(item.first, item.second);
        const QString token = values.value("access_token");
        const auto returnedMe = WebURL::site(values.value("me"));
        if (token.isEmpty() || values.value("token_type").toLower() != "bearer" || !returnedMe) {
            done(std::nullopt, {}, QString::fromUtf8("Your site didn’t return a valid token.")); return;
        }
        Account account;
        account.me = *returnedMe; account.micropub = pending.config.micropub; account.tokenEndpoint = pending.config.tokenEndpoint;
        account.scope = values.value("scope");
        if (*returnedMe == pending.config.me) { done(account, token, {}); return; }
        // IndieAuth lets a server return a more specific profile URL, provided it names the same authorization server.
        discover(http, returnedMe->toString(), [account, token, pending, done](std::optional<SignInConfiguration> confirmed, QString err) mutable {
            if (!confirmed) { done(std::nullopt, {}, err); return; }
            if (confirmed->authorizationEndpoint != pending.config.authorizationEndpoint) { done(std::nullopt, {}, "Your site signed in a different address."); return; }
            account.micropub = confirmed->micropub;
            done(account, token, {});
        });
    });
}
}

// MARK: Micropub

QNetworkRequest MicropubClient::request(const QUrl &url) const {
    QNetworkRequest req(url);
    req.setRawHeader("Authorization", "Bearer " + m_token.toUtf8());
    req.setRawHeader("Accept", "application/json");
    req.setTransferTimeout(60000);
    return req;
}

void MicropubClient::query(const QString &q, const QMap<QString, QString> &params, std::function<void(const Response &)> done) {
    QUrl url = m_endpoint;
    QUrlQuery query(url);
    query.addQueryItem("q", q);
    for (auto it = params.begin(); it != params.end(); ++it) query.addQueryItem(it.key(), QString(QUrl::toPercentEncoding(it.value())));
    url.setQuery(query);
    m_http->send(request(url), "GET", {}, done);
}

void MicropubClient::configuration(std::function<void(std::optional<ServerConfig>, QString)> done) {
    MicropubClient self = *this;
    query("config", {}, [self, done](const Response &r) mutable {
        if (auto e = Net::check(r)) { done(std::nullopt, e->message); return; }
        auto config = std::make_shared<ServerConfig>(ServerConfig::fromJson(QJsonDocument::fromJson(r.body).object()));
        auto channels = [self, config, done]() mutable {
            if (!config->channels.isEmpty()) { done(*config, {}); return; }
            self.query("channels", {}, [config, done](const Response &c) {
                if (!Net::check(c)) config->channels = ServerConfig::fromJson(QJsonDocument::fromJson(c.body).object()).channels;
                done(*config, {});
            });
        };
        if (!config->targets.isEmpty()) { channels(); return; }
        self.query("syndicate-to", {}, [config, channels](const Response &s) mutable {
            if (!Net::check(s)) {
                const ServerConfig more = ServerConfig::fromJson(QJsonDocument::fromJson(s.body).object());
                config->targets = more.targets;
                if (!config->thread) config->thread = more.thread;
            }
            channels();
        });
    });
}

QUrl MicropubClient::location(const Response &r, QString *error) const {
    const QString value = r.header("location");
    const QUrl url = (r.url.isEmpty() ? m_endpoint : r.url).resolved(QUrl(value));
    if (value.isEmpty() || !WebURL::parse(url.toString())) {
        if (error) *error = QString::fromUtf8("The server accepted the request but returned no valid Location header. It may have published. Check your site before retrying; your draft is retained.");
        return {};
    }
    return url;
}

static QHttpPart filePart(const QString &name, const Attachment &a, QHttpMultiPart *owner, bool *ok) {
    QHttpPart part;
    auto safe = [](QString s) { return s.remove('\r').remove('\n').replace('"', '_'); };
    part.setHeader(QNetworkRequest::ContentTypeHeader, safe(a.mimeType));
    part.setHeader(QNetworkRequest::ContentDispositionHeader, QString("form-data; name=\"%1\"; filename=\"%2\"").arg(safe(name), safe(a.filename)));
    auto *file = new QFile(a.path, owner);
    *ok = file->open(QIODevice::ReadOnly);
    part.setBodyDevice(file);
    return part;
}

static QHttpPart textPart(const QString &name, const QString &value) {
    QHttpPart part;
    QString n = name; n.remove('\r').remove('\n').replace('"', '_');
    part.setHeader(QNetworkRequest::ContentDispositionHeader, QString("form-data; name=\"%1\"").arg(n));
    part.setBody(value.toUtf8());
    return part;
}

void MicropubClient::upload(const Attachment &a, const QUrl &mediaEndpoint, std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done) {
    auto *multi = new QHttpMultiPart(QHttpMultiPart::FormDataType);
    bool ok = false;
    multi->append(filePart("file", a, multi, &ok));
    if (!ok) { delete multi; done({}, OtsoError{"The drawing file is missing from the tablet.", 0}, Response()); return; }
    QNetworkRequest req = request(mediaEndpoint);
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::NoLessSafeRedirectPolicy);
    QNetworkReply *reply = m_http->manager()->post(req, multi);
    multi->setParent(reply);
    MicropubClient self = *this;
    QObject::connect(reply, &QNetworkReply::finished, reply, [reply, self, done] {
        Response r;
        r.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        r.body = reply->readAll(); r.error = reply->error(); r.errorString = reply->errorString(); r.url = reply->url();
        for (const auto &pair : reply->rawHeaderPairs()) r.headers[QString::fromLatin1(pair.first).toLower()] = QString::fromUtf8(pair.second);
        reply->deleteLater();
        if (auto e = Net::check(r)) { done({}, e, r); return; }
        QString err;
        const QUrl url = self.location(r, &err);
        if (url.isEmpty()) done({}, OtsoError{err, r.status}, r); else done(url, std::nullopt, r);
    });
}

void MicropubClient::postJson(const QJsonObject &body, std::function<void(const Response &)> done) {
    QNetworkRequest req = request(m_endpoint);
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    m_http->send(req, "POST", QJsonDocument(body).toJson(QJsonDocument::Compact), done);
}

void MicropubClient::create(const Draft &d, const Preferences &prefs, const std::optional<ThreadSupport> &thread, bool formEncoded,
                            std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done) {
    QString err;
    const QJsonObject payload = Payload::create(d, prefs, thread, &err);
    if (payload.isEmpty()) { done({}, OtsoError{err, 0}, Response()); return; }
    MicropubClient self = *this;
    auto finish = [self, done](const Response &r) {
        if (auto e = Net::check(r)) { done({}, e, r); return; }
        QString err;
        const QUrl url = self.location(r, &err);
        if (url.isEmpty()) done({}, OtsoError{err, r.status}, r); else done(url, std::nullopt, r);
    };
    QList<Attachment> pending;
    for (const Attachment &a : d.attachments) if (a.remoteUrl.isEmpty()) pending << a;
    if (pending.isEmpty() && !formEncoded) { postJson(payload, finish); return; }
    const auto pairs = Payload::formPairs(d, payload);
    if (pending.isEmpty()) {
        QNetworkRequest req = request(m_endpoint);
        req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
        m_http->send(req, "POST", Net::formEncode(pairs), finish);
        return;
    }
    // No media endpoint: the files go with the post as multipart.
    auto *multi = new QHttpMultiPart(QHttpMultiPart::FormDataType);
    for (const auto &[k, v] : pairs) multi->append(textPart(k, v));
    int photo = 0, audio = 0;
    for (const Attachment &a : pending) {
        bool ok = false;
        if (a.isAudio()) multi->append(filePart(QString("audio[%1]").arg(audio++), a, multi, &ok));
        else {
            multi->append(filePart(QString("photo[%1]").arg(photo), a, multi, &ok));
            if (!a.alt.isEmpty()) multi->append(textPart(QString("photo-alt[%1]").arg(photo), a.alt));
            ++photo;
        }
        if (!ok) { delete multi; done({}, OtsoError{"The drawing file is missing from the tablet.", 0}, Response()); return; }
    }
    QNetworkRequest req = request(m_endpoint);
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::NoLessSafeRedirectPolicy);
    QNetworkReply *reply = m_http->manager()->post(req, multi);
    multi->setParent(reply);
    QObject::connect(reply, &QNetworkReply::finished, reply, [reply, finish] {
        Response r;
        r.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        r.body = reply->readAll(); r.error = reply->error(); r.errorString = reply->errorString(); r.url = reply->url();
        for (const auto &pair : reply->rawHeaderPairs()) r.headers[QString::fromLatin1(pair.first).toLower()] = QString::fromUtf8(pair.second);
        reply->deleteLater();
        finish(r);
    });
}

void MicropubClient::update(const Draft &d, const Preferences &prefs, std::function<void(QUrl, std::optional<OtsoError>, const Response &)> done) {
    QString err;
    const QJsonObject body = Payload::update(d, prefs, &err);
    if (body.isEmpty()) { done({}, OtsoError{err, 0}, Response()); return; }
    MicropubClient self = *this;
    const QUrl editUrl = d.editUrl;
    postJson(body, [self, done, editUrl](const Response &r) {
        if (auto e = Net::check(r)) { done({}, e, r); return; }
        if (!r.header("location").isEmpty()) {
            QString err;
            const QUrl url = self.location(r, &err);
            if (!url.isEmpty()) { done(url, std::nullopt, r); return; }
        }
        done(editUrl, std::nullopt, r);
    });
}

void MicropubClient::remove(const QUrl &url, std::function<void(std::optional<OtsoError>, const Response &)> done) {
    postJson({{"action", "delete"}, {"url", url.toString()}}, [done](const Response &r) { done(Net::check(r), r); });
}

void MicropubClient::syndicate(const QJsonObject &body, std::function<void(std::optional<OtsoError>, const Response &)> done) {
    postJson(body, [done](const Response &r) { done(Net::check(r), r); });
}

void MicropubClient::source(const QUrl &url, std::function<void(std::optional<Draft>, QString)> done) {
    // p3k-content-type asks Quill-compatible servers for Markdown source instead of rendered HTML.
    query("source", {{"url", url.toString()}, {"p3k-content-type", "text/markdown"}}, [url, done](const Response &r) {
        if (auto e = Net::check(r)) { done(std::nullopt, e->message); return; }
        QString err;
        auto d = MF2::draftFromSource(QJsonDocument::fromJson(r.body).object(), url, &err);
        done(d, err);
    });
}

void MicropubClient::post(const QUrl &url, std::function<void(std::optional<Post>)> done) {
    query("source", {{"url", url.toString()}}, [url, done](const Response &r) {
        if (Net::check(r)) { done(std::nullopt); return; }
        done(Post::fromMf2(QJsonDocument::fromJson(r.body).object(), url));
    });
}

void MicropubClient::posts(int limit, const QString &after, std::function<void(bool, PostPage, QString)> done) {
    QMap<QString, QString> params{{"limit", QString::number(limit)}};
    if (!after.isEmpty()) params["after"] = after;
    query("source", params, [done](const Response &r) {
        if (auto e = Net::check(r)) {
            if (QList<int>{400, 404, 405, 422, 501}.contains(e->status)) { done(false, {}, {}); return; }
            done(true, {}, e->message); return;
        }
        const QJsonObject o = QJsonDocument::fromJson(r.body).object();
        if (!o["items"].isArray()) { done(false, {}, {}); return; }
        PostPage page;
        for (const QJsonValue &v : o["items"].toArray()) if (auto p = Post::fromMf2(v.toObject())) page.posts << *p;
        page.after = o["paging"].toObject()["after"].toString();
        done(true, page, {});
    });
}

// MARK: Library sync

namespace LibrarySync {
struct State {
    Http *http;
    std::optional<MicropubClient> client;
    QUrl me;
    QSet<QString> known, cursors;
    std::function<void(const QList<Post> &)> progress;
    std::function<void(Result)> done;
    int maxPages;
    int pages = 0;
    Result result;
    QSet<QUrl> visited;
};

static bool reachesKnown(const State &s, const QList<Post> &page) {
    if (s.known.isEmpty()) return false;
    for (const Post &p : page) if (s.known.contains(p.id())) return true;
    return false;
}

static void feedPage(std::shared_ptr<State> s, const QUrl &url) {
    if (s->visited.contains(url) || s->visited.size() >= s->maxPages) { s->result.finished = s->visited.contains(url); s->done(s->result); return; }
    s->visited.insert(url);
    s->http->get(url, [s](const Response &r) {
        if (auto e = Net::check(r)) { s->result.error = e->message; s->done(s->result); return; }
        QUrl next;
        const QList<Post> page = Feed::parse(r.body, &next);
        s->result.posts << page;
        s->progress(page);
        if (next.isEmpty() || reachesKnown(*s, page)) { s->result.finished = true; s->done(s->result); return; }
        feedPage(s, next);
    });
}

static void micropubPage(std::shared_ptr<State> s, const QString &after) {
    s->client->posts(100, after, [s, after](bool supported, PostPage page, QString error) {
        if (!error.isEmpty()) { s->result.error = error; s->done(s->result); return; }
        if (!supported) {
            if (s->pages > 0) { s->result.finished = true; s->done(s->result); return; }
            // No listing: fall back to the site's feed.
            s->http->get(s->me, [s](const Response &r) {
                if (auto e = Net::check(r)) { s->result.error = e->message; s->done(s->result); return; }
                const QList<QUrl> feeds = Feed::links(QString::fromUtf8(r.body), r.url.isEmpty() ? s->me : r.url);
                if (feeds.isEmpty()) { s->result.error = QString::fromUtf8("Your site doesn’t list its posts."); s->done(s->result); return; }
                s->result.source = "feed";
                feedPage(s, feeds.first());
            });
            return;
        }
        s->result.source = "micropub";
        ++s->pages;
        s->result.posts << page.posts;
        s->progress(page.posts);
        if (reachesKnown(*s, page.posts) || page.after.isEmpty() || page.posts.isEmpty() || s->cursors.contains(page.after)) {
            s->result.finished = true; s->done(s->result); return;
        }
        if (s->pages >= s->maxPages) { s->result.finished = false; s->done(s->result); return; }
        s->cursors.insert(page.after);
        micropubPage(s, page.after);
    });
}

void fetch(Http *http, MicropubClient client, const QUrl &me, const QSet<QString> &known,
           std::function<void(const QList<Post> &)> progress, std::function<void(Result)> done, int maxPages) {
    auto s = std::make_shared<State>();
    s->http = http; s->client = client; s->me = me; s->known = known; s->progress = progress; s->done = done; s->maxPages = maxPages;
    micropubPage(s, {});
}
}
