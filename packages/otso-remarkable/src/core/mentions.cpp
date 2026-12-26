#include "mentions.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <algorithm>

std::optional<SocialAccount> SocialAccount::of(const QUrl &link) {
    const QString host = link.host().toLower();
    const QStringList parts = link.path().split('/', Qt::SkipEmptyParts);
    if (host.isEmpty() || parts.isEmpty()) return std::nullopt;
    const QString &first = parts[0];
    if (host == "bsky.app") {
        if (first != "profile" || parts.size() < 2) return std::nullopt;
        return SocialAccount{SocialService::Bluesky, parts[1], {}};
    }
    if (first.size() > 1 && first.startsWith('@') && first.count('@') == 1)
        return SocialAccount{SocialService::Mastodon, first.mid(1), QUrl("https://" + host)};
    if (first == "users" && parts.size() >= 2) return SocialAccount{SocialService::Mastodon, parts[1], QUrl("https://" + host)};
    return std::nullopt;
}

std::optional<SocialAccount> SocialAccount::find(SocialService service, const QList<SyndicationTarget> &targets, const QList<Post> &posts) {
    for (const SyndicationTarget &t : targets)
        if (Social::forTarget(t) == service) if (const auto a = of(t.user); a && a->service == service) return a;
    QList<std::pair<SocialAccount, int>> counts;
    for (const Post &p : posts) for (const QUrl &u : p.syndication) {
        const auto a = of(u);
        if (!a || a->service != service) continue;
        auto it = std::find_if(counts.begin(), counts.end(), [&](const auto &c) { return c.first == *a; });
        if (it == counts.end()) counts.append({*a, 1}); else ++it->second;
    }
    const auto best = std::max_element(counts.begin(), counts.end(), [](const auto &a, const auto &b) { return a.second < b.second; });
    if (best == counts.end()) return std::nullopt;
    return best->first;
}

namespace Mentions {
std::optional<Query> query(const QString &text, int caret) {
    if (caret > text.size()) return std::nullopt;
    int start = caret;
    while (start > 0 && (text[start - 1].isLetterOrNumber() || QString("_.-@").contains(text[start - 1]))) --start;
    if (start >= caret || text[start] != '@') return std::nullopt;
    if (start > 0 && !text[start - 1].isSpace() && text[start - 1] != '(' && text[start - 1] != QChar(0x2014)) return std::nullopt;
    return Query{start, caret, text.mid(start + 1, caret - start - 1).toLower()};
}

QList<FollowedAccount> matching(const QString &query, const QList<FollowedAccount> &follows, const QStringList &services, int limit) {
    QList<std::pair<int, FollowedAccount>> found;
    for (const FollowedAccount &a : follows) {
        if (!services.isEmpty() && !services.contains(a.service)) continue;
        const int rank = a.handle.startsWith(query, Qt::CaseInsensitive) ? 0 : a.name.startsWith(query, Qt::CaseInsensitive) ? 1
                       : a.handle.contains(query, Qt::CaseInsensitive) || a.name.contains(query, Qt::CaseInsensitive) ? 2 : 3;
        if (rank < 3) found.append({rank, a});
    }
    std::stable_sort(found.begin(), found.end(), [](const auto &a, const auto &b) {
        return a.first != b.first ? a.first < b.first : a.second.handle.compare(b.second.handle, Qt::CaseInsensitive) < 0;
    });
    QList<FollowedAccount> out;
    for (const auto &f : found) if (out.size() < limit) out << f.second;
    return out;
}

QList<Suggestion> suggestions(const QString &text, int caret, const QList<FollowedAccount> &follows, const QStringList &services, int limit) {
    QList<Suggestion> out;
    const auto q = query(text, caret);
    if (!q) return out;
    // The handle goes in with a space after it.
    const bool spaced = q->end < text.size() && text[q->end].isSpace();
    for (const FollowedAccount &a : matching(q->text, follows, services, limit)) {
        if (a.handle.compare(q->text, Qt::CaseInsensitive) == 0) continue;   // typed in full, it needs no help
        const QString handle = "@" + a.handle + (spaced ? "" : " ");
        out << Suggestion{a.name, "@" + a.handle, {q->start, q->end, handle, int(q->start + handle.size() + (spaced ? 1 : 0))}};
    }
    return out;
}
}

namespace SocialFollows {
QList<FollowedAccount> blueskyPage(const QByteArray &body, QString *cursor) {
    const QJsonObject page = QJsonDocument::fromJson(body).object();
    if (cursor) *cursor = page["cursor"].toString();
    QList<FollowedAccount> out;
    for (const QJsonValue &v : page["follows"].toArray()) {
        const QString handle = v["handle"].toString(), name = v["displayName"].toString().trimmed();
        if (!handle.isEmpty() && handle != "handle.invalid") out << FollowedAccount{Social::key(SocialService::Bluesky), handle, name.isEmpty() ? handle : name};
    }
    return out;
}

QList<FollowedAccount> mastodonPage(const QByteArray &body, const QString &host) {
    QList<FollowedAccount> out;
    for (const QJsonValue &v : QJsonDocument::fromJson(body).array()) {
        const QString acct = v["acct"].toString(), name = v["display_name"].toString().trimmed();
        if (!acct.isEmpty()) out << FollowedAccount{Social::key(SocialService::Mastodon), acct.contains('@') ? acct : acct + "@" + host, name.isEmpty() ? acct : name};
    }
    return out;
}

QUrl nextLink(const QString &header) {
    static const QRegularExpression next(R"re(<([^>]*)>[^<]*?rel="?next"?)re");
    const auto m = next.match(header);
    return m.hasMatch() ? QUrl(m.captured(1)) : QUrl();
}

namespace {
struct Reading {
    Http *http;
    std::function<void(std::optional<QList<FollowedAccount>>)> done;
    QList<FollowedAccount> found;
    QSet<QString> seen;     // pages already read, so a server that repeats itself ends the reading
    int pagesLeft;
    void finish() {
        QList<FollowedAccount> out;
        QSet<QString> handles;
        for (const FollowedAccount &a : std::as_const(found)) {
            const QString key = a.handle.toLower();
            if (!handles.contains(key)) { handles.insert(key); out << a; }
        }
        done(out);
    }
};

void readBluesky(std::shared_ptr<Reading> r, const QString &base, const QString &cursor) {
    if (r->pagesLeft-- <= 0) { r->finish(); return; }
    const QString url = cursor.isEmpty() ? base : base + "&cursor=" + QUrl::toPercentEncoding(cursor);
    r->http->get(QUrl(url), [r, base](const Response &response) {
        if (Net::check(response)) { r->done(std::nullopt); return; }
        QString next;
        r->found << blueskyPage(response.body, &next);
        if (next.isEmpty() || r->seen.contains(next)) { r->finish(); return; }
        r->seen.insert(next);
        readBluesky(r, base, next);
    });
}

void readMastodon(std::shared_ptr<Reading> r, const QUrl &url, const QUrl &instance) {
    if (r->pagesLeft-- <= 0) { r->finish(); return; }
    r->seen.insert(url.toString());
    r->http->get(url, [r, instance](const Response &response) {
        if (Net::check(response)) { r->done(std::nullopt); return; }
        r->found << mastodonPage(response.body, instance.host());
        const QUrl next = nextLink(response.header("link"));
        // Only the instance itself is followed to the next page.
        const bool same = next.scheme() == instance.scheme() && next.host() == instance.host() && next.port() == instance.port();
        if (!next.isValid() || !same || r->seen.contains(next.toString())) { r->finish(); return; }
        readMastodon(r, next, instance);
    });
}
}

void fetch(Http *http, const SocialAccount &account, std::function<void(std::optional<QList<FollowedAccount>>)> done, int maxPages) {
    auto r = std::make_shared<Reading>(Reading{http, done, {}, {}, maxPages});
    if (account.service == SocialService::Bluesky) {
        readBluesky(r, "https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?limit=100&actor=" + QUrl::toPercentEncoding(account.handle), {});
        return;
    }
    const QUrl instance = account.instance;
    if (!Net::secure(instance)) { done(std::nullopt); return; }
    const QString base = instance.toString(QUrl::StripTrailingSlash) + "/api/v1/accounts/";
    http->get(QUrl(base + "lookup?acct=" + QUrl::toPercentEncoding(account.handle)), [r, base, instance](const Response &response) {
        const QString id = QJsonDocument::fromJson(response.body).object()["id"].toString();
        if (Net::check(response) || id.isEmpty()) { r->done(std::nullopt); return; }
        readMastodon(r, QUrl(base + QUrl::toPercentEncoding(id) + "/following?limit=80"), instance);
    });
}
}

QJsonObject FollowStore::read(const QUrl &site) const {
    const QJsonObject o = m_store->readJson(kFile);
    return o["site"].toString() == site.toString() ? o : QJsonObject{{"site", site.toString()}};
}

QList<FollowedAccount> FollowStore::load(const QUrl &site) const {
    QList<FollowedAccount> out;
    for (const QJsonValue &v : read(site)["accounts"].toArray()) out << FollowedAccount{v["service"].toString(), v["handle"].toString(), v["name"].toString()};
    return out;
}

QList<SocialService> FollowStore::due(const QUrl &site, qint64 now) const {
    const QJsonObject updated = read(site)["updated"].toObject();
    QList<SocialService> out;
    for (SocialService s : {SocialService::Bluesky, SocialService::Mastodon}) {
        const qint64 age = now - qint64(updated[Social::key(s)].toDouble());
        if (age < 0 || age > 24 * 60 * 60 * 1000) out << s;
    }
    return out;
}

void FollowStore::keep(const QUrl &site, SocialService service, const QList<FollowedAccount> &found, qint64 now) const {
    QJsonObject o = read(site);
    QJsonArray accounts;
    for (const QJsonValue &v : o["accounts"].toArray()) if (v["service"].toString() != Social::key(service)) accounts.append(v);
    for (const FollowedAccount &a : found) accounts.append(QJsonObject{{"service", a.service}, {"handle", a.handle}, {"name", a.name}});
    QJsonObject updated = o["updated"].toObject();
    updated[Social::key(service)] = double(now);
    o["accounts"] = accounts;
    o["updated"] = updated;
    m_store->writeJson(kFile, o);
}
