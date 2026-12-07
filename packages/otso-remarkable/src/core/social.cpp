#include "social.h"
#include "json.h"
#include <QJsonArray>
#include <QRegularExpression>
#include <QTextBoundaryFinder>

std::optional<ThreadSupport> ThreadSupport::fromJson(const QJsonValue &v) {
    if (!v.isObject()) return std::nullopt;
    const QJsonObject o = v.toObject();
    ThreadSupport t;
    auto number = [](const QJsonValue &x) -> int { return x.isDouble() && x.toDouble() > 0 ? int(x.toDouble()) : 0; };
    if (!o["property"].toString().isEmpty()) t.property = o["property"].toString();
    if (!o["photo-property"].toString().isEmpty()) t.photoProperty = o["photo-property"].toString();
    if (int n = number(o["max-posts"])) t.maxPosts = n;
    t.maxPosts = qMax(1, t.maxPosts);
    if (int n = number(o["max-photos-per-post"])) t.maxPhotosPerPost = n;
    const QJsonObject limits = o["limits"].toObject();
    for (auto it = limits.begin(); it != limits.end(); ++it)
        if (int n = number(it.value().toObject()["characters"])) t.limits[it.key().toLower()] = n;
    const QJsonObject tp = o["target-properties"].toObject();
    for (auto it = tp.begin(); it != tp.end(); ++it)
        if (!it.value().toString().isEmpty()) t.targetProperties[it.key()] = it.value().toString();
    t.linkPlaceholder = o["link-placeholder"].toString();
    return t;
}

bool ThreadSupport::separates(const QStringList &uids) const {
    if (uids.isEmpty()) return false;
    for (const QString &u : uids) if (!targetProperties.contains(u)) return false;
    return true;
}

namespace Social {
QString key(SocialService s) { return s == SocialService::Bluesky ? "bluesky" : "mastodon"; }
QString name(SocialService s) { return s == SocialService::Bluesky ? "Bluesky" : "Mastodon"; }
int defaultLimit(SocialService s) { return s == SocialService::Bluesky ? 300 : 500; }
int limit(SocialService s, const std::optional<ThreadSupport> &support) {
    return support && support->limits.contains(key(s)) ? support->limits[key(s)] : defaultLimit(s);
}

static std::optional<SocialService> fromLink(const QUrl &link) {
    const QStringList parts = link.path().split('/', Qt::SkipEmptyParts);
    const QString host = link.host().toLower();
    if (host == "bsky.app" && parts.size() >= 2 && parts[0] == "profile") return SocialService::Bluesky;
    if (!parts.isEmpty() && parts[0].startsWith('@') && parts[0].size() > 1 && !parts[0].mid(1).contains('@') && !host.isEmpty()) return SocialService::Mastodon;
    if (parts.size() >= 2 && parts[0] == "users" && !host.isEmpty()) return SocialService::Mastodon;
    return std::nullopt;
}

std::optional<SocialService> forTarget(const SyndicationTarget &t) {
    if (!t.user.isEmpty()) if (auto s = fromLink(t.user)) return s;
    const QString words = (t.service + " " + t.name + " " + t.uid).toLower();
    if (words.contains("bluesky") || words.contains("bsky")) return SocialService::Bluesky;
    if (words.contains("mastodon") || fromLink(QUrl(t.uid)) == SocialService::Mastodon) return SocialService::Mastodon;
    return std::nullopt;
}

// Grapheme clusters, as Swift's String.count counts them.
static int graphemes(const QString &s) {
    QTextBoundaryFinder f(QTextBoundaryFinder::Grapheme, s);
    int n = 0;
    while (f.toNextBoundary() != -1) ++n;
    return n;
}

int count(const QString &text, SocialService s) {
    if (s != SocialService::Mastodon) return graphemes(text);
    QString c = text;
    c.replace(QRegularExpression("https?://[^\\s]+"), QString(23, 'x'));
    c.replace(QRegularExpression("@([\\w.-]+)@[\\w.-]+"), "@\\1");
    return graphemes(c);
}
int countLinking(const QString &text, SocialService s, const QString &link) {
    const QString t = text.trimmed();
    if (link.isEmpty()) return count(t, s);
    return count(t.isEmpty() ? link : t + "\n\n" + link, s);
}
int defaultCount(const QString &title, const QString &text, const QString &link, SocialService s) {
    QStringList parts;
    for (const QString &p : {title.trimmed(), text.trimmed()}) if (!p.isEmpty()) parts << p;
    const QString source = parts.join("\n\n");
    return count(source.isEmpty() ? link : source + "\n\n" + link, s);
}
QString likelyLink(const QUrl &site) {
    QString base = site.isEmpty() ? "https://example.com" : site.toString();
    while (base.endsWith('/')) base.chop(1);
    return base + "/2026/12/01/" + QString(24, 'x') + "/";
}

static QStringList sentences(const QString &text) {
    QStringList out;
    QTextBoundaryFinder f(QTextBoundaryFinder::Sentence, text);
    int start = 0;
    while (f.toNextBoundary() != -1) {
        const int end = f.position();
        out << text.mid(start, end - start);
        start = end;
    }
    return out.isEmpty() ? QStringList{text} : out;
}

static QStringList units(const QString &text, int level) {
    QStringList pieces;
    if (level == 0) { QString t = text; t.replace(QRegularExpression("\\n[ \\t]*\\n\\s*"), "\n\n"); pieces = t.split("\n\n"); }
    else if (level == 1) pieces = sentences(text);
    else pieces = text.split(QRegularExpression("\\s+"), Qt::SkipEmptyParts);
    QStringList out;
    for (const QString &p : pieces) if (!p.trimmed().isEmpty()) out << p.trimmed();
    return out;
}

static QStringList hardSplit(const QString &text, const std::function<bool(const QString &)> &fits) {
    QStringList posts;
    QString current;
    QTextBoundaryFinder f(QTextBoundaryFinder::Grapheme, text);
    int start = 0;
    while (f.toNextBoundary() != -1) {
        const QString ch = text.mid(start, f.position() - start);
        start = f.position();
        if (fits(current + ch)) current += ch;
        else { if (!current.isEmpty()) posts << current; current = ch; }
    }
    if (!current.isEmpty()) posts << current;
    return posts;
}

static QStringList pack(const QString &text, int level, const std::function<bool(const QString &)> &fits) {
    if (fits(text)) return {text};
    if (level >= 3) return hardSplit(text, fits);
    static const QStringList separators = {"\n\n", " ", " "};
    QStringList posts;
    QString current;
    for (const QString &unit : units(text, level)) {
        const QString joined = current.isEmpty() ? unit : current + separators[level] + unit;
        if (fits(joined)) { current = joined; continue; }
        if (!current.isEmpty()) { posts << current; current.clear(); }
        if (fits(unit)) current = unit;
        else {
            QStringList pieces = pack(unit, level + 1, fits);
            current = pieces.isEmpty() ? QString() : pieces.takeLast();
            posts << pieces;
        }
    }
    if (!current.isEmpty()) posts << current;
    return posts;
}

QStringList split(const QString &text, const std::function<bool(const QString &)> &fits, const QString &link) {
    const QString source = text.trimmed();
    QStringList posts = source.isEmpty() ? QStringList() : pack(source, 0, fits);
    if (link.isEmpty() || posts.isEmpty()) return posts;
    const QString last = posts.takeLast();
    auto fitsWithLink = [&](const QString &p) { return fits(p + "\n\n" + link); };
    if (fitsWithLink(last)) posts << last;
    else posts << pack(last, 0, fitsWithLink);
    return posts;
}

QString problem(const SocialCopy &copy, const QStringList &uids, const ThreadSupport &support) {
    const QStringList check = copy.separate ? uids : QStringList{uids.isEmpty() ? QString() : uids.first()};
    for (const QString &uid : check) {
        const auto posts = SocialCopy::written(copy.posts(uid));
        if (!posts) continue;
        if (posts->contains(QString())) return "Every post of the thread needs text, or remove the empty one.";
        if (posts->size() > support.maxPosts) return QString("A thread can have at most %1 posts.").arg(support.maxPosts);
    }
    return {};
}

QJsonObject properties(const SocialCopy &copy, const QStringList &uids, const ThreadSupport &support) {
    auto values = [&](const QStringList &posts) -> std::optional<QJsonArray> {
        auto w = SocialCopy::written(posts);
        if (!w) return std::nullopt;
        if (copy.linkBack && !support.linkPlaceholder.isEmpty()) (*w)[w->size() - 1] += "\n\n" + support.linkPlaceholder;
        return J::strings(*w);
    };
    QJsonObject out;
    if (uids.isEmpty()) return out;
    if (!copy.separate) {
        if (auto v = values(copy.shared)) out[support.property] = *v;
        return out;
    }
    for (const QString &uid : uids)
        if (support.targetProperties.contains(uid))
            if (auto v = values(copy.targets.value(uid))) out[support.targetProperties[uid]] = *v;
    return out;
}
}

ServerConfig ServerConfig::fromJson(const QJsonObject &o) {
    ServerConfig c;
    if (auto u = WebURL::parse(o["media-endpoint"].toString())) c.mediaEndpoint = *u;
    for (const QJsonValue &item : o["syndicate-to"].toArray()) {
        const QJsonObject t = item.toObject();
        const QString uid = t["uid"].toString(t["target"].toString());
        if (uid.isEmpty()) continue;
        SyndicationTarget target;
        target.uid = uid;
        target.name = t["name"].toString(t["target"].toString(uid));
        target.service = t["service"].isObject() ? t["service"].toObject()["name"].toString() : t["service"].toString();
        if (auto u = WebURL::parse(t["user"].toObject()["url"].toString())) target.user = *u;
        c.targets << target;
    }
    for (const QJsonValue &v : o["channels"].toArray()) {
        const QString ch = v.isString() ? v.toString() : v.toObject()["uid"].toString();
        if (!ch.isEmpty()) c.channels << ch;
    }
    c.visibility = J::stringList(o["visibility"]);
    for (const QJsonValue &v : o["post-types"].toArray()) if (!v.toObject()["type"].toString().isEmpty()) c.postTypes << v.toObject()["type"].toString();
    c.thread = ThreadSupport::fromJson(o["syndication-thread"]);
    return c;
}

QJsonObject ServerConfig::toJson() const {
    // Kept on device so the composer works offline; written back in the q=config shape.
    QJsonArray targetsJson;
    for (const SyndicationTarget &t : targets) {
        QJsonObject o{{"uid", t.uid}, {"name", t.name}};
        if (!t.service.isEmpty()) o["service"] = QJsonObject{{"name", t.service}};
        if (!t.user.isEmpty()) o["user"] = QJsonObject{{"url", t.user.toString()}};
        targetsJson.append(o);
    }
    QJsonObject o{{"syndicate-to", targetsJson}, {"channels", J::strings(channels)}, {"visibility", J::strings(visibility)}};
    if (!mediaEndpoint.isEmpty()) o["media-endpoint"] = mediaEndpoint.toString();
    QJsonArray types;
    for (const QString &t : postTypes) types.append(QJsonObject{{"type", t}});
    o["post-types"] = types;
    if (thread) {
        QJsonObject limits, tp;
        for (auto it = thread->limits.begin(); it != thread->limits.end(); ++it) limits[it.key()] = QJsonObject{{"characters", it.value()}};
        for (auto it = thread->targetProperties.begin(); it != thread->targetProperties.end(); ++it) tp[it.key()] = it.value();
        QJsonObject t{{"property", thread->property}, {"photo-property", thread->photoProperty}, {"max-posts", thread->maxPosts},
                      {"max-photos-per-post", thread->maxPhotosPerPost}, {"limits", limits}, {"target-properties", tp}};
        if (!thread->linkPlaceholder.isEmpty()) t["link-placeholder"] = thread->linkPlaceholder;
        o["syndication-thread"] = t;
    }
    return o;
}
