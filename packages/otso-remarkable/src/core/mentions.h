#pragma once
#include "net.h"
#include "postlinks.h"
#include "social.h"
#include "store.h"

// Someone the person follows, offered when they type @. The handle is a Bluesky one such as `alice.bsky.social`,
// or a Mastodon address such as `alice@example.social`.
struct FollowedAccount { QString service, handle, name; };

// The person's own account on a network, which their follows are read from.
struct SocialAccount {
    SocialService service;
    QString handle;     // a Bluesky handle or DID, or a Mastodon username
    QUrl instance;      // the Mastodon instance, such as https://social.example
    bool operator==(const SocialAccount &o) const { return service == o.service && handle == o.handle && instance == o.instance; }
    // Reads a profile or post link: `bsky.app/profile/<handle>/…` or `https://<instance>/@<user>/…`.
    static std::optional<SocialAccount> of(const QUrl &link);
    // The account the server names for a network, else the one most of the site's syndicated copies belong to.
    static std::optional<SocialAccount> find(SocialService service, const QList<SyndicationTarget> &targets, const QList<Post> &posts);
};

// Suggests followed accounts while an @mention is typed. Keep the rules the same as the Android app's Mentions.
namespace Mentions {
struct Query { int start, end; QString text; };
// The handle being typed just before the cursor, after an @ that stands on its own: an email address isn't a mention.
std::optional<Query> query(const QString &text, int caret);
// Followed accounts that match what was typed, best first. `services` are Social::key names; empty means all.
QList<FollowedAccount> matching(const QString &query, const QList<FollowedAccount> &follows, const QStringList &services = {}, int limit = 8);
QList<Suggestion> suggestions(const QString &text, int caret, const QList<FollowedAccount> &follows, const QStringList &services = {}, int limit = 8);
}

namespace SocialFollows {
// Everyone the account follows, from the network's public API; nothing when it can't be read.
void fetch(Http *http, const SocialAccount &account, std::function<void(std::optional<QList<FollowedAccount>>)> done, int maxPages = 50);
QList<FollowedAccount> blueskyPage(const QByteArray &body, QString *cursor);
QList<FollowedAccount> mastodonPage(const QByteArray &body, const QString &host);
QUrl nextLink(const QString &header);
}

// Followed accounts kept on the tablet, so mentions work offline and the networks are asked at most daily.
class FollowStore {
public:
    explicit FollowStore(const Store *store) : m_store(store) {}
    QList<FollowedAccount> load(const QUrl &site) const;
    // The networks not read in the last day.
    QList<SocialService> due(const QUrl &site, qint64 now) const;
    // Keeps what one network answered, and leaves the other's accounts as they were.
    void keep(const QUrl &site, SocialService service, const QList<FollowedAccount> &found, qint64 now) const;
    void clear() const { m_store->remove(kFile); }
private:
    static constexpr const char *kFile = "follows.json";
    QJsonObject read(const QUrl &site) const;
    const Store *m_store;
};
