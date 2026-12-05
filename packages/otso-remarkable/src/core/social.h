#pragma once
#include "model.h"
#include <QJsonObject>
#include <QJsonValue>
#include <functional>

// The syndication side of a Micropub server: targets, thread support, and social text counting.
// Mirrors OtsoKit's Discovery.swift, SyndicationThread.swift, SocialText.swift and SocialCopy.swift.

struct SyndicationTarget {
    QString uid, name, service;
    QUrl user;
};

// A server's support for sending a post's social copy as a thread, from `syndication-thread` in q=config.
struct ThreadSupport {
    QString property = "syndication-thread";
    QString photoProperty = "syndication-photo-post";
    int maxPosts = 20;
    int maxPhotosPerPost = 4;
    QMap<QString, int> limits;
    QMap<QString, QString> targetProperties;
    QString linkPlaceholder;
    static std::optional<ThreadSupport> fromJson(const QJsonValue &v);
    bool separates(const QStringList &uids) const;
};

enum class SocialService { Bluesky, Mastodon };

namespace Social {
QString key(SocialService s);
QString name(SocialService s);
int defaultLimit(SocialService s);
int limit(SocialService s, const std::optional<ThreadSupport> &support);
std::optional<SocialService> forTarget(const SyndicationTarget &t);
// Characters as the network counts them. Mastodon counts every link as 23 and a mention as its username.
int count(const QString &text, SocialService s);
// Characters in one written post, counting the link back the server adds to the last one.
int countLinking(const QString &text, SocialService s, const QString &link);
int defaultCount(const QString &title, const QString &text, const QString &link, SocialService s);
// An address as long as the post's will likely be, for counting before the post exists.
QString likelyLink(const QUrl &site);
// Splits text into posts that each fit, at paragraphs, then sentences, then words.
QStringList split(const QString &text, const std::function<bool(const QString &)> &fits, const QString &reservingLink = {});
// A problem that stops the post being sent, such as an empty post in the middle of a thread.
QString problem(const SocialCopy &copy, const QStringList &uids, const ThreadSupport &support);
// The post properties that carry the written text, for the targets chosen.
QJsonObject properties(const SocialCopy &copy, const QStringList &uids, const ThreadSupport &support);
}

struct ServerConfig {
    QUrl mediaEndpoint;
    QList<SyndicationTarget> targets;
    QStringList channels, visibility, postTypes;
    std::optional<ThreadSupport> thread;
    static ServerConfig fromJson(const QJsonObject &o);
    QJsonObject toJson() const;
};
