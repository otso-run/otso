#include "post.h"
#include "json.h"
#include "text.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <QXmlStreamReader>
#include <algorithm>

QMap<QString, QString> editableValuesFor(const Draft &d);

// A picture's type from its address: a drawing is a .png, most photos .jpg.
static QString imageType(const QString &link) {
    const QString ext = QUrl(link).path().section('.', -1).toLower();
    if (ext == "png") return "image/png";
    if (ext == "gif") return "image/gif";
    if (ext == "webp") return "image/webp";
    if (ext == "svg") return "image/svg+xml";
    return "image/jpeg";
}

namespace MF2 {
QString text(const QJsonValue &value) {
    const QJsonValue first = value.isArray() ? value.toArray().first() : value;
    if (first.isString()) return first.toString();
    if (first.isObject()) {
        const QJsonObject o = first.toObject();
        if (o["value"].isString()) return o["value"].toString();
        if (o["html"].isString()) return HTML::text(o["html"].toString());
        if (o["properties"].toObject().contains("name")) return text(o["properties"].toObject()["name"]);
    }
    return {};
}
QString url(const QJsonValue &value) {
    const QJsonArray a = value.toArray();
    if (a.isEmpty()) return {};
    const QJsonValue f = a.first();
    if (f.isString()) return f.toString();
    const QJsonObject o = f.toObject();
    const QJsonArray u = o["properties"].toObject()["url"].toArray();
    if (!u.isEmpty() && u.first().isString()) return u.first().toString();
    return o["value"].toString();
}
Content content(const QJsonValue &value) {
    const QJsonArray a = value.toArray();
    if (a.isEmpty()) return {};
    const QJsonValue f = a.first();
    if (f.isString()) return {f.toString(), {}, false};
    const QJsonObject o = f.toObject();
    Content c;
    c.hasHtml = o["html"].isString();
    c.html = o["html"].toString();
    c.text = o["value"].isString() ? o["value"].toString() : (c.hasHtml ? HTML::text(c.html) : QString());
    return c;
}
PostKind discover(const QString &type, const QJsonObject &p) {
    if (type == "h-event") return PostKind::Event;
    if (type == "h-review") return PostKind::Review;
    if (p.contains("itinerary")) return PostKind::Itinerary;
    if (p.contains("workout")) return PostKind::Exercise;
    if (p.contains("weight")) return PostKind::Weight;
    if (p.contains("like-of")) return PostKind::Like;
    if (p.contains("repost-of")) return PostKind::Repost;
    if (p.contains("bookmark-of")) return PostKind::Bookmark;
    if (p.contains("in-reply-to")) return PostKind::Reply;
    if (text(p["p3k-content-type"]).startsWith("code/")) return PostKind::Code;
    if (p.contains("photo")) return PostKind::Photo;
    const QString name = text(p["name"]).trimmed();
    const QString body = content(p["content"]).text.trimmed();
    if (!name.isEmpty() && !body.startsWith(name)) return PostKind::Article;
    return PostKind::Note;
}

std::optional<Draft> draftFromSource(const QJsonObject &value, const QUrl &url, QString *error) {
    const QJsonObject p = value["properties"].toObject();
    if (p.isEmpty()) { if (error) *error = "The source response contains no properties."; return std::nullopt; }
    const QString type = value["type"].toArray().isEmpty() ? "h-entry" : value["type"].toArray().first().toString();
    const PostKind kind = discover(type, p);
    if (!Kind::isEditable(kind)) { if (error) *error = Kind::title(kind) + QString::fromUtf8(" posts can’t be edited here yet."); return std::nullopt; }
    Draft d(kind);
    d.editUrl = url;
    d.title = text(p["name"]);
    const Content c = content(p["content"]);
    if (c.hasHtml && (kind == PostKind::Article || !HTML::isPlain(c.html))) { d.content = c.html; d.isHTML = true; }
    else d.content = c.hasHtml ? HTML::text(c.html) : c.text;
    if (kind != PostKind::Article && kind != PostKind::Code && !d.title.isEmpty() && d.content.startsWith(d.title)) d.title.clear();
    if (!Kind::targetProperty(kind).isEmpty()) d.target = MF2::url(p[Kind::targetProperty(kind)]);
    d.tags = J::stringList(p["category"]).join(", ");
    const QString format = text(p["p3k-content-type"]);
    if (kind == PostKind::Code) d.fields["language"] = QString(format).remove("code/");
    else if (!format.isEmpty()) d.fields["p3k-content-type"] = format;
    d.published = text(p["published"]);
    if (Kind::hasPhotoProperty(kind)) {
        for (const QJsonValue &v : p["photo"].toArray()) {
            const QString link = v.isString() ? v.toString() : v.toObject()["value"].toString();
            if (link.isEmpty()) continue;
            Attachment a;
            a.id = link; a.filename = QUrl(link).fileName(); a.mimeType = imageType(link);
            a.alt = v.toObject()["alt"].toString(); a.remoteUrl = QUrl(link);
            d.attachments << a;
        }
    }
    if (const QString main = MF2::url(p["featured"]); !main.isEmpty()) d.fields["featured"] = main;
    if (kind == PostKind::Article) {
        // An article's `photo` values are the pictures sent with its social copies.
        QStringList social;
        for (const QJsonValue &v : p["photo"].toArray()) {
            const QString link = v.isString() ? v.toString() : v.toObject()["value"].toString();
            if (!link.isEmpty()) social << link;
        }
        if (!social.isEmpty()) d.fields["social-photos"] = social.join('\n');
    }
    d.original = editableValuesFor(d);
    return d;
}
}

// Declared in payload.h; kept here to avoid a cycle in the header graph.
#include "payload.h"
QMap<QString, QString> editableValuesFor(const Draft &d) { return Payload::editableValues(d); }

QString Post::displayTitle() const {
    for (const QString &v : {name, text, photoAlt, target}) {
        const QString line = v.trimmed();
        if (!line.isEmpty()) return line.left(200);
    }
    return url.path() == "/" ? url.toString() : url.path();
}

QStringList Post::terms(const QString &query) {
    static const QRegularExpression space("\\s+");
    return query.split(space, Qt::SkipEmptyParts);
}

bool Post::matches(const QString &query) const { return matches(terms(query)); }

bool Post::matches(const QStringList &terms) const {
    if (terms.isEmpty()) return true;
    // Each term must appear in some field; checking fields one by one avoids building a joined copy.
    const QString u = url.toString(), c = categories.join("\n");
    for (const QString &t : terms) {
        bool found = false;
        for (const QString *f : {&name, &text, &photoAlt, &target, &u, &c})
            if (f->contains(t, Qt::CaseInsensitive)) { found = true; break; }
        if (!found) return false;
    }
    return true;
}

QJsonObject Post::toJson() const {
    QJsonArray s;
    for (const QUrl &u : syndication) s.append(u.toString());
    QJsonObject o{{"url", url.toString()}, {"kind", Kind::key(kind)}, {"name", name}, {"text", text}, {"target", target},
                  {"categories", J::strings(categories)}, {"photoAlt", photoAlt}, {"isDraft", isDraft}, {"syndication", s}, {"thread", J::strings(thread)}};
    if (!photo.isEmpty()) o["photo"] = photo.toString();
    if (published.isValid()) o["published"] = published.toUTC().toString(Qt::ISODate);
    return o;
}

Post Post::fromJson(const QJsonObject &o) {
    Post p;
    p.url = QUrl(o["url"].toString()); p.kind = Kind::fromKey(o["kind"].toString()).value_or(PostKind::Note);
    p.name = o["name"].toString(); p.text = o["text"].toString(); p.target = o["target"].toString();
    p.categories = J::stringList(o["categories"]); p.photo = QUrl(o["photo"].toString()); p.photoAlt = o["photoAlt"].toString();
    p.published = QDateTime::fromString(o["published"].toString(), Qt::ISODate); p.isDraft = o["isDraft"].toBool();
    for (const QString &u : J::stringList(o["syndication"])) p.syndication << QUrl(u);
    p.thread = J::stringList(o["thread"]);
    return p;
}

std::optional<Post> Post::fromMf2(const QJsonObject &value, const QUrl &fallback) {
    const QJsonObject p = value["properties"].toObject();
    if (!value.contains("properties")) return std::nullopt;
    const QString type = value["type"].toArray().isEmpty() ? "h-entry" : value["type"].toArray().first().toString();
    QUrl url;
    if (auto u = WebURL::parse(J::stringList(p["url"]).value(0))) url = *u; else url = fallback;
    if (url.isEmpty()) return std::nullopt;
    Post post;
    post.url = url;
    post.kind = MF2::discover(type, p);
    const MF2::Content c = MF2::content(p["content"]);
    post.name = MF2::text(p["name"]);
    post.text = MF2::text(p["p3k-content-type"]) == "text/markdown" ? Markdown::text(c.text) : c.text;
    if (post.kind != PostKind::Article && post.name.trimmed() == post.text.left(post.name.size()).trimmed()) post.name.clear();
    for (const QString &k : {"in-reply-to", "bookmark-of", "like-of", "repost-of"}) {
        const QString t = MF2::url(p[k]);
        if (!t.isEmpty()) { post.target = t; break; }
    }
    post.categories = J::stringList(p["category"]);
    const QJsonArray photos = p["photo"].toArray();
    if (!photos.isEmpty()) {
        const QJsonValue ph = photos.first();
        const QString raw = ph.isString() ? ph.toString() : ph.toObject()["value"].toString(ph.toObject()["url"].toString());
        if (auto u = WebURL::parse(url.resolved(QUrl(raw)).toString())) post.photo = *u;
        post.photoAlt = ph.toObject()["alt"].toString();
    } else if (c.hasHtml) {
        if (auto img = HTML::firstImage(c.html)) { post.photo = img->first; post.photoAlt = img->second; }
    }
    if (auto d = Dates::parseLoose(MF2::text(p["published"]))) post.published = *d;
    post.isDraft = MF2::text(p["post-status"]) == "draft" || (p["draft"].toArray().first().isBool() && p["draft"].toArray().first().toBool());
    for (const QJsonValue &v : p["syndication"].toArray()) {
        QString raw = v.isString() ? v.toString() : v.toObject()["value"].toString();
        if (raw.isEmpty()) raw = J::stringList(v.toObject()["properties"].toObject()["url"]).value(0);
        if (auto u = WebURL::parse(raw)) post.syndication << *u;
    }
    QStringList thread;
    for (const QString &t : J::stringList(p["syndication-thread"])) if (!t.trimmed().isEmpty()) thread << t;
    if (thread.size() > 1) post.thread = thread;
    return post;
}

Post Post::fromDraft(const Draft &d, const QUrl &url) {
    Post p;
    p.url = url; p.kind = d.kind; p.name = d.title;
    p.text = d.isHTML ? HTML::text(d.content) : (d.fields.value("p3k-content-type") == "text/markdown" ? Markdown::text(d.content) : d.content);
    p.target = d.target;
    for (const QString &t : d.tags.split(',')) if (!t.trimmed().isEmpty()) p.categories << t.trimmed();
    for (const Attachment &a : d.attachments) if (!a.isAudio()) { p.photo = a.remoteUrl; p.photoAlt = a.alt; break; }
    p.published = Dates::parseZoned(d.published).value_or(QDateTime::currentDateTimeUtc());
    p.isDraft = d.remoteDraft;
    return p;
}

// MARK: Feeds

namespace Feed {
QList<QUrl> links(const QString &html, const QUrl &base) {
    static const QMap<QString, int> ranked{{"application/feed+json", 0}, {"application/json", 1}, {"application/atom+xml", 2}, {"application/rss+xml", 3}};
    QList<std::pair<int, QUrl>> found;
    auto it = QRegularExpression("<link\\b[^>]*>", QRegularExpression::CaseInsensitiveOption).globalMatch(html);
    while (it.hasNext()) {
        const QString tag = it.next().captured(0);
        auto attribute = [&](const QString &name) {
            const auto m = QRegularExpression("\\b" + name + "\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+)", QRegularExpression::CaseInsensitiveOption).match(tag);
            QString v = m.captured(1);
            if (v.startsWith('"') || v.startsWith('\'')) v = v.mid(1, v.size() - 2);
            return v;
        };
        if (!attribute("rel").toLower().split(' ').contains("alternate")) continue;
        const QString type = attribute("type").toLower();
        if (!ranked.contains(type)) continue;
        const QUrl url = base.resolved(QUrl(attribute("href").replace("&amp;", "&")));
        bool dup = false;
        for (const auto &f : found) dup = dup || f.second == url;
        if (!dup && url.isValid()) found.append({ranked[type], url});
    }
    std::stable_sort(found.begin(), found.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
    QList<QUrl> out;
    for (const auto &f : found) out << f.second;
    return out;
}

static Post feedPost(const QUrl &url, const QString &title, const QString &html, const QString &text, const QString &image, const QString &date, const QStringList &tags) {
    const QString body = !html.isEmpty() ? HTML::text(html) : text;
    const QString name = title.trimmed();
    const auto picture = html.isEmpty() ? std::nullopt : HTML::firstImage(html);
    Post p;
    p.url = url;
    p.kind = !name.isEmpty() && !body.startsWith(name) ? PostKind::Article : (picture || !image.isEmpty() ? PostKind::Photo : PostKind::Note);
    p.name = p.kind == PostKind::Article ? name : QString();
    p.text = body;
    if (auto u = WebURL::parse(image)) p.photo = *u; else if (picture) p.photo = picture->first;
    if (picture) p.photoAlt = picture->second;
    p.categories = tags;
    if (auto d = Dates::parseLoose(date)) p.published = *d;
    return p;
}

QList<Post> parse(const QByteArray &data, QUrl *next) {
    QList<Post> posts;
    QJsonParseError err;
    const QJsonDocument doc = QJsonDocument::fromJson(data, &err);
    if (err.error == QJsonParseError::NoError && doc.isObject()) {
        const QJsonObject feed = doc.object();
        for (const QJsonValue &v : feed["items"].toArray()) {
            const QJsonObject o = v.toObject();
            const auto url = WebURL::parse(o["url"].toString(o["id"].toString()));
            if (!url) continue;
            posts << feedPost(*url, o["title"].toString(), o["content_html"].toString(), o["content_text"].toString(o["summary"].toString()),
                              o["image"].toString(), o["date_published"].toString(), J::stringList(o["tags"]));
        }
        if (next) { const auto n = WebURL::parse(feed["next_url"].toString()); *next = n ? *n : QUrl(); }
        return posts;
    }
    if (next) *next = QUrl();
    QXmlStreamReader xml(data);
    QMap<QString, QString> current;
    bool inEntry = false;
    while (!xml.atEnd()) {
        xml.readNext();
        if (xml.isStartElement()) {
            const QString n = xml.qualifiedName().toString();
            if (n == "item" || n == "entry") { inEntry = true; current.clear(); continue; }
            if (!inEntry) continue;
            const auto attrs = xml.attributes();
            if (n == "link" && attrs.hasAttribute("href") && (!attrs.hasAttribute("rel") || attrs.value("rel") == QLatin1String("alternate"))) {
                current["link"] = attrs.value("href").toString(); xml.skipCurrentElement(); continue;
            }
            if (n == "category" && attrs.hasAttribute("term")) { current["category"] = attrs.value("term").toString(); xml.skipCurrentElement(); continue; }
            const QString key = n == "content:encoded" ? "content" : n;
            const QString value = xml.readElementText(QXmlStreamReader::IncludeChildElements).trimmed();
            if (!value.isEmpty() && !current.contains(key)) current[key] = value;
        } else if (xml.isEndElement()) {
            const QString n = xml.qualifiedName().toString();
            if ((n == "item" || n == "entry") && inEntry) {
                inEntry = false;
                const auto url = WebURL::parse(current.value("link", current.value("guid")));
                if (!url) continue;
                posts << feedPost(*url, current.value("title"), current.value("content", current.value("description", current.value("summary"))), {}, {},
                                  current.value("published", current.value("pubDate", current.value("updated"))),
                                  current.contains("category") ? QStringList{current["category"]} : QStringList());
            }
        }
    }
    return posts;
}
}

// MARK: Syndication

namespace SyndicatedCopy {
QString service(const QUrl &url) {
    QString host = url.host().toLower();
    host.remove(QRegularExpression("^www\\."));
    static const QMap<QString, QString> known{{"bsky.app", "Bluesky"}, {"bsky.social", "Bluesky"}, {"twitter.com", "X"}, {"x.com", "X"},
        {"threads.net", "Threads"}, {"threads.com", "Threads"}, {"github.com", "GitHub"}, {"flickr.com", "Flickr"}, {"instagram.com", "Instagram"},
        {"facebook.com", "Facebook"}, {"linkedin.com", "LinkedIn"}, {"medium.com", "Medium"}, {"micro.blog", "Micro.blog"},
        {"tumblr.com", "Tumblr"}, {"youtube.com", "YouTube"}};
    if (known.contains(host)) return known[host];
    for (auto it = known.begin(); it != known.end(); ++it) if (host.endsWith("." + it.key())) return it.value();
    const QString path = url.path();
    if (QRegularExpression("^/@[^/]+/\\d+/?$").match(path).hasMatch() || QRegularExpression("^/users/[^/]+/statuses/\\d+/?$").match(path).hasMatch()
        || host.contains("mastodon") || host.endsWith(".social")) return "Mastodon";
    return host.isEmpty() ? url.toString() : host;
}
}

QList<SyndicationTarget> unsyndicated(const Post &post, const QList<SyndicationTarget> &targets) {
    QSet<QString> hosts, services, seen;
    for (const QUrl &u : post.syndication) {
        if (u == post.url) continue;
        const QString s = SyndicatedCopy::service(u);
        if (seen.contains(s)) continue;
        seen.insert(s);
        hosts.insert(u.host().toLower());
        if (s.size() >= 4) services.insert(s.toLower());
    }
    QList<SyndicationTarget> out;
    for (const SyndicationTarget &t : targets) {
        const QString host = QUrl(t.uid).host().toLower();
        if (!host.isEmpty() && hosts.contains(host)) continue;
        const QString words = (t.name + " " + t.uid).toLower();
        bool matched = false;
        for (const QString &s : services) matched = matched || words.contains(s);
        if (!matched) out << t;
    }
    return out;
}

// MARK: Library

void Library::replace(const QList<Post> &fetched, const QString &src, bool keeping, bool done, const QDateTime &now) {
    QSet<QString> seen;
    QList<Post> merged;
    for (const Post &p : fetched) if (!seen.contains(p.id())) { seen.insert(p.id()); merged << p; }
    if (src == "feed" || keeping) for (const Post &p : posts) if (!seen.contains(p.id())) { seen.insert(p.id()); merged << p; }
    std::stable_sort(merged.begin(), merged.end(), [](const Post &a, const Post &b) {
        if (a.published.isValid() && b.published.isValid()) return a.published > b.published;
        return a.published.isValid() && !b.published.isValid();
    });
    posts = merged; source = src; synced = now; complete = done;
}

void Library::upsert(const Post &p) {
    for (Post &existing : posts) if (existing.id() == p.id()) { existing = p; return; }
    posts.prepend(p);
}

QList<Post> Library::search(const QString &query) const {
    const QStringList t = Post::terms(query);
    QList<Post> out;
    for (const Post &p : posts) if (p.matches(t)) out << p;
    return out;
}

QJsonObject Library::toJson() const {
    QJsonArray a;
    for (const Post &p : posts) a.append(p.toJson());
    QJsonObject o{{"posts", a}, {"source", source}, {"complete", complete}};
    if (synced.isValid()) o["synced"] = synced.toUTC().toString(Qt::ISODate);
    return o;
}

Library Library::fromJson(const QJsonObject &o) {
    Library l;
    for (const QJsonValue &v : o["posts"].toArray()) l.posts << Post::fromJson(v.toObject());
    l.source = o["source"].toString(); l.synced = QDateTime::fromString(o["synced"].toString(), Qt::ISODate); l.complete = o["complete"].toBool();
    return l;
}

namespace Highlight {
QString mark(const QString &text, const QStringList &terms) {
    // Find each match's span, merge overlaps, then escape the pieces between.
    QList<QPair<int, int>> spans;
    for (const QString &t : terms) {
        if (t.isEmpty()) continue;
        for (int i = text.indexOf(t, 0, Qt::CaseInsensitive); i >= 0; i = text.indexOf(t, i + t.size(), Qt::CaseInsensitive))
            spans << qMakePair(i, i + int(t.size()));
    }
    std::sort(spans.begin(), spans.end());
    QString out;
    int at = 0;
    for (int k = 0; k < spans.size(); ++k) {
        int start = qMax(spans[k].first, at), end = spans[k].second;
        while (k + 1 < spans.size() && spans[k + 1].first <= end) end = qMax(end, spans[++k].second);
        if (end <= at) continue;
        out += text.mid(at, start - at).toHtmlEscaped() + "<b><u>" + text.mid(start, end - start).toHtmlEscaped() + "</u></b>";
        at = end;
    }
    return out + text.mid(at).toHtmlEscaped();
}

QString excerpt(const QString &text, const QStringList &terms, int width) {
    int first = -1;
    for (const QString &t : terms) {
        const int i = text.indexOf(t, 0, Qt::CaseInsensitive);
        if (i >= 0 && (first < 0 || i < first)) first = i;
    }
    if (first < 0) return {};
    int start = qMax(0, first - width / 3);
    // Start at a word, not in the middle of one.
    if (start > 0) { const int sp = text.indexOf(' ', start); if (sp >= 0 && sp < first) start = sp + 1; }
    QString part = text.mid(start, width);
    static const QRegularExpression space("\\s+");
    part.replace(space, " ");
    return (start > 0 ? "…" : "") + part.trimmed() + (start + width < text.size() ? "…" : "");
}
}
