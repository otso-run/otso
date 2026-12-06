#pragma once
#include "model.h"
#include "social.h"
#include <QJsonObject>

// A published post as kept on the tablet for listing, search and editing. Mirrors OtsoKit's Library.swift.
struct Post {
    QUrl url;
    PostKind kind = PostKind::Note;
    QString name, text, target;
    QStringList categories;
    QUrl photo;
    QString photoAlt;
    QDateTime published;
    bool isDraft = false;
    QList<QUrl> syndication;
    QStringList thread;

    QString id() const { return url.toString(); }
    QString displayTitle() const;
    bool matches(const QString &query) const;
    // Search terms split once, so a list can be filtered without splitting the query per post.
    static QStringList terms(const QString &query);
    bool matches(const QStringList &terms) const;
    QJsonObject toJson() const;
    static Post fromJson(const QJsonObject &o);
    // Reads a microformats2 object, such as an item from q=source.
    static std::optional<Post> fromMf2(const QJsonObject &value, const QUrl &fallback = {});
    // What a just-sent draft looks like in the list until the next sync.
    static Post fromDraft(const Draft &d, const QUrl &url);
};

namespace MF2 {
QString text(const QJsonValue &value);
QString url(const QJsonValue &value);
struct Content { QString text; QString html; bool hasHtml = false; };
Content content(const QJsonValue &value);
PostKind discover(const QString &type, const QJsonObject &properties);
// A draft for editing a post, from its q=source properties. Fills *error on failure.
std::optional<Draft> draftFromSource(const QJsonObject &value, const QUrl &url, QString *error);
}

namespace Feed {
// Feed links in a page, best first: JSON Feed, then Atom, then RSS.
QList<QUrl> links(const QString &html, const QUrl &base);
// Posts in a JSON Feed, Atom or RSS document, and the next page for JSON Feed.
QList<Post> parse(const QByteArray &data, QUrl *next = nullptr);
}

// Search results: matched words marked in bold and underlined, for a Text in StyledText format.
namespace Highlight {
// The text, HTML-escaped, with every match of every term (any case) wrapped in <b><u>…</u></b>.
QString mark(const QString &text, const QStringList &terms);
// About `width` characters around the first match, on one line, with "…" where it's cut. Empty if no term matches.
QString excerpt(const QString &text, const QStringList &terms, int width = 150);
}

namespace SyndicatedCopy {
QString service(const QUrl &url);
}
// The server's targets this post has no copy on yet, judged by host or service name.
QList<SyndicationTarget> unsyndicated(const Post &post, const QList<SyndicationTarget> &targets);

struct Library {
    QList<Post> posts;
    QString source; // "micropub" or "feed"
    QDateTime synced;
    bool complete = false;
    // Newest first; `keeping` holds on to posts the fetch did not include.
    void replace(const QList<Post> &fetched, const QString &source, bool keeping, bool complete, const QDateTime &now = QDateTime::currentDateTimeUtc());
    void upsert(const Post &p);
    QList<Post> search(const QString &query) const;
    QJsonObject toJson() const;
    static Library fromJson(const QJsonObject &o);
};
