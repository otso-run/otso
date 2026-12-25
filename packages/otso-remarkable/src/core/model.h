#pragma once
#include <QDateTime>
#include <QJsonObject>
#include <QList>
#include <QMap>
#include <QString>
#include <QStringList>
#include <QUrl>
#include <optional>

// The post types, formats and drafts of the Otso apps, matching OtsoKit (packages/otso-ios).

enum class PostKind { Note, Photo, Reply, Article, Bookmark, Like, Repost, Event, Review, Itinerary, Code, Weight, Exercise };

namespace Kind {
QList<PostKind> all();
QString key(PostKind k);
QString title(PostKind k);
std::optional<PostKind> fromKey(const QString &key);
// The Micropub property naming the page a post responds to, if any.
QString targetProperty(PostKind k);
// Kinds the composer edits in place; structured posts are edited on the site.
bool isEditable(PostKind k);
bool hasEditableText(PostKind k);
// Kinds whose photos are a `photo` property; an article's sit in its content instead.
bool hasPhotoProperty(PostKind k);
bool isMarkdownKind(PostKind k);
}

enum class ContentFormat { Plain, Markdown, Html };
namespace Format {
QString key(ContentFormat f);
QString title(ContentFormat f);
std::optional<ContentFormat> fromKey(const QString &key);
QList<ContentFormat> supported(PostKind k);
std::optional<ContentFormat> fitted(ContentFormat f, PostKind k);
}

struct Attachment {
    QString id;
    QString path;      // local file, empty once only the remote copy is known
    QString filename;
    QString mimeType;
    QString alt;
    QUrl remoteUrl;
    bool isAudio() const { return mimeType.startsWith("audio/"); }
    QJsonObject toJson() const;
    static Attachment fromJson(const QJsonObject &o);
    static Attachment make(const QString &path, const QString &mime, const QString &alt = {});
};

struct Leg {
    QString transitType = "air", operatorName, number, origin, destination, departure, arrival;
    QJsonObject toJson() const;
    static Leg fromJson(const QJsonObject &o);
};

// Text written for a new post's copies on Bluesky and Mastodon. Empty means the server writes its own.
struct SocialCopy {
    QStringList shared;
    QMap<QString, QStringList> targets;
    bool separate = false;
    bool linkBack = true;
    QStringList posts(const QString &uid) const { return separate ? targets.value(uid) : shared; }
    void set(const QStringList &posts, const QString &uid);
    static std::optional<QStringList> written(const QStringList &posts);
    bool isEmpty() const;
    bool operator==(const SocialCopy &o) const { return shared == o.shared && targets == o.targets && separate == o.separate && linkBack == o.linkBack; }
    QJsonObject toJson() const;
    static SocialCopy fromJson(const QJsonObject &o);
};

struct Draft {
    QString id;
    PostKind kind = PostKind::Note;
    QString title, content;
    bool isHTML = false;
    QString target, tags, slug, visibility, channel;
    QStringList syndication;
    std::optional<SocialCopy> socialCopy;
    QString location, published;
    bool remoteDraft = false;
    QMap<QString, QString> fields;
    QList<Leg> legs;
    QList<Attachment> attachments;
    QUrl editUrl;
    std::optional<QMap<QString, QString>> original;
    QUrl accountUrl;
    QDateTime modified = QDateTime::currentDateTimeUtc();
    // When the draft was started, as ISO 8601 with the writer's offset ("2026-12-05T18:01:00-05:00");
    // empty for drafts from before it was kept. Names the draft's file on GitHub.
    QString created;
    // Where the draft is in the person's own order (DraftOrder): milliseconds, highest first. None until the
    // drafts hub gives it one or it is moved.
    std::optional<double> position;
    // The position to order by. A draft that never had one goes by when it last changed.
    double place() const { return position ? *position : double(modified.toMSecsSinceEpoch()); }

    Draft();
    explicit Draft(PostKind k);
    QString displayTitle() const;
    bool isBlank() const;
    ContentFormat format() const;
    void setFormat(ContentFormat f);
    QJsonObject toJson() const;
    static Draft fromJson(const QJsonObject &o);
};

struct Preferences {
    QString slugField = "mp-slug";
    QString syndicationField = "mp-syndicate-to";
    bool htmlContent = true;
    QString weightUnit = "lb";
    ContentFormat format = ContentFormat::Markdown;
    QMap<PostKind, ContentFormat> formatOverrides;
    QList<PostKind> hiddenKinds;
    QList<PostKind> visibleKinds() const;
    std::optional<ContentFormat> formatFor(PostKind k) const;
    QJsonObject toJson() const;
    static Preferences fromJson(const QJsonObject &o);
};

// Fills in what a post type needs before it can be edited.
void prepareDraft(Draft &d, PostKind kind, const Preferences &prefs = Preferences());

struct Account {
    QUrl me, micropub, tokenEndpoint;
    QString scope = "create update media";
    bool permits(const QString &action) const { return scope.split(' ', Qt::SkipEmptyParts).contains(action); }
    bool isValid() const { return me.isValid() && micropub.isValid(); }
    QJsonObject toJson() const;
    static Account fromJson(const QJsonObject &o);
};

struct Receipt {
    QString title;
    PostKind kind = PostKind::Note;
    QUrl url;
    QDateTime date;
    QString status;
    static Receipt from(const Draft &d, const QUrl &url, const QDateTime &now = QDateTime::currentDateTimeUtc());
    QJsonObject toJson() const;
    static Receipt fromJson(const QJsonObject &o);
};

// An error with the HTTP status when it came from a server.
struct OtsoError {
    QString message;
    int status = 0;
};

namespace WebURL {
// A valid http(s) URL without credentials, or an error message.
std::optional<QUrl> parse(const QString &value, QString *error = nullptr);
std::optional<QUrl> site(const QString &value, QString *error = nullptr);
}

namespace Dates {
// An ISO 8601 date-time with a time zone, as Micropub expects.
bool isZoned(const QString &value);
std::optional<QDateTime> parseZoned(const QString &value);
// Lenient parse for dates servers send.
std::optional<QDateTime> parseLoose(const QString &value);
QString nowIso(const QDateTime &now = QDateTime::currentDateTime());
}
