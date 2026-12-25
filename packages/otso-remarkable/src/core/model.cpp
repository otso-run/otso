#include "model.h"
#include "json.h"
#include "text.h"
#include <QFileInfo>
#include <QJsonArray>
#include <QRegularExpression>
#include <QUuid>
#include <QTimeZone>

namespace Kind {
QList<PostKind> all() {
    return {PostKind::Note, PostKind::Photo, PostKind::Reply, PostKind::Article, PostKind::Bookmark, PostKind::Like, PostKind::Repost,
            PostKind::Event, PostKind::Review, PostKind::Itinerary, PostKind::Code, PostKind::Weight, PostKind::Exercise};
}
QString key(PostKind k) {
    switch (k) {
    case PostKind::Note: return "note";
    case PostKind::Photo: return "photo";
    case PostKind::Reply: return "reply";
    case PostKind::Article: return "article";
    case PostKind::Bookmark: return "bookmark";
    case PostKind::Like: return "like";
    case PostKind::Repost: return "repost";
    case PostKind::Event: return "event";
    case PostKind::Review: return "review";
    case PostKind::Itinerary: return "itinerary";
    case PostKind::Code: return "code";
    case PostKind::Weight: return "weight";
    case PostKind::Exercise: return "exercise";
    }
    return "note";
}
QString title(PostKind k) { QString s = key(k); s[0] = s[0].toUpper(); return s; }
std::optional<PostKind> fromKey(const QString &k) {
    for (PostKind p : all()) if (key(p) == k) return p;
    return std::nullopt;
}
QString targetProperty(PostKind k) {
    switch (k) {
    case PostKind::Reply: return "in-reply-to";
    case PostKind::Bookmark: return "bookmark-of";
    case PostKind::Like: return "like-of";
    case PostKind::Repost: return "repost-of";
    default: return {};
    }
}
bool isEditable(PostKind k) {
    return QList<PostKind>{PostKind::Note, PostKind::Photo, PostKind::Reply, PostKind::Article, PostKind::Bookmark, PostKind::Like, PostKind::Repost, PostKind::Code}.contains(k);
}
bool hasEditableText(PostKind k) { return k == PostKind::Reply || k == PostKind::Bookmark; }
bool hasPhotoProperty(PostKind k) {
    return QList<PostKind>{PostKind::Note, PostKind::Photo, PostKind::Reply, PostKind::Bookmark}.contains(k);
}
bool isMarkdownKind(PostKind k) {
    return QList<PostKind>{PostKind::Note, PostKind::Photo, PostKind::Reply, PostKind::Article, PostKind::Bookmark}.contains(k);
}
}

namespace Format {
QString key(ContentFormat f) { return f == ContentFormat::Plain ? "plain" : f == ContentFormat::Markdown ? "markdown" : "html"; }
QString title(ContentFormat f) { return f == ContentFormat::Plain ? "Plain Text" : f == ContentFormat::Markdown ? "Markdown" : "HTML"; }
std::optional<ContentFormat> fromKey(const QString &k) {
    if (k == "plain") return ContentFormat::Plain;
    if (k == "markdown") return ContentFormat::Markdown;
    if (k == "html") return ContentFormat::Html;
    return std::nullopt;
}
QList<ContentFormat> supported(PostKind k) {
    using F = ContentFormat;
    switch (k) {
    case PostKind::Note: case PostKind::Photo: case PostKind::Reply: case PostKind::Bookmark: return {F::Plain, F::Markdown, F::Html};
    case PostKind::Article: return {F::Markdown, F::Html};
    case PostKind::Event: return {F::Plain, F::Markdown};
    case PostKind::Review: return {F::Plain, F::Html};
    default: return {};
    }
}
std::optional<ContentFormat> fitted(ContentFormat f, PostKind k) {
    const auto options = supported(k);
    if (options.contains(f)) return f;
    if (f == ContentFormat::Plain && options.contains(ContentFormat::Markdown)) return ContentFormat::Markdown;
    if (options.contains(ContentFormat::Plain)) return ContentFormat::Plain;
    if (!options.isEmpty()) return options.first();
    return std::nullopt;
}
}

// MARK: Attachment, Leg, SocialCopy

QJsonObject Attachment::toJson() const {
    return {{"id", id}, {"path", path}, {"filename", filename}, {"mimeType", mimeType}, {"alt", alt}, {"remoteURL", remoteUrl.toString()}};
}
Attachment Attachment::fromJson(const QJsonObject &o) {
    Attachment a;
    a.id = o["id"].toString(QUuid::createUuid().toString(QUuid::WithoutBraces));
    a.path = o["path"].toString(); a.filename = o["filename"].toString(); a.mimeType = o["mimeType"].toString("image/png");
    a.alt = o["alt"].toString(); a.remoteUrl = QUrl(o["remoteURL"].toString());
    return a;
}
Attachment Attachment::make(const QString &path, const QString &mime, const QString &alt) {
    Attachment a;
    a.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    a.path = path; a.filename = QFileInfo(path).fileName(); a.mimeType = mime; a.alt = alt;
    return a;
}

QJsonObject Leg::toJson() const {
    return {{"transitType", transitType}, {"operatorName", operatorName}, {"number", number}, {"origin", origin},
            {"destination", destination}, {"departure", departure}, {"arrival", arrival}};
}
Leg Leg::fromJson(const QJsonObject &o) {
    Leg l;
    l.transitType = o["transitType"].toString("air"); l.operatorName = o["operatorName"].toString(); l.number = o["number"].toString();
    l.origin = o["origin"].toString(); l.destination = o["destination"].toString();
    l.departure = o["departure"].toString(); l.arrival = o["arrival"].toString();
    return l;
}

void SocialCopy::set(const QStringList &p, const QString &uid) {
    if (separate && !uid.isEmpty()) targets[uid] = p; else shared = p;
}
std::optional<QStringList> SocialCopy::written(const QStringList &posts) {
    // Empty posts are left out: a thread item added and left blank (or emptied) isn't sent.
    QStringList t;
    for (const QString &p : posts) if (!p.trimmed().isEmpty()) t << p.trimmed();
    if (t.isEmpty()) return std::nullopt;
    return t;
}
bool SocialCopy::isEmpty() const {
    if (!separate) return !written(shared);
    for (const QStringList &v : targets) if (written(v)) return false;
    return true;
}
QJsonObject SocialCopy::toJson() const {
    QJsonObject t;
    for (auto it = targets.begin(); it != targets.end(); ++it) t[it.key()] = J::strings(it.value());
    return {{"shared", J::strings(shared)}, {"targets", t}, {"separate", separate}, {"linkBack", linkBack}};
}
SocialCopy SocialCopy::fromJson(const QJsonObject &o) {
    SocialCopy c;
    c.shared = J::stringList(o["shared"]);
    const QJsonObject t = o["targets"].toObject();
    for (auto it = t.begin(); it != t.end(); ++it) c.targets[it.key()] = J::stringList(it.value());
    c.separate = o["separate"].toBool(); c.linkBack = o["linkBack"].toBool(true);
    return c;
}

// MARK: Draft

Draft::Draft() : id(QUuid::createUuid().toString(QUuid::WithoutBraces)) {}
Draft::Draft(PostKind k) : Draft() { kind = k; }

QString Draft::displayTitle() const {
    const QString body = isHTML ? HTML::text(content) : content;
    QString alt;
    for (const Attachment &a : attachments) if (!a.alt.isEmpty()) { alt = a.alt; break; }
    for (const QString &value : {title, body, alt, target}) {
        // The first line with words, without Markdown heading or quote markers.
        for (QString line : value.split('\n')) {
            line = line.trimmed();
            while (line.startsWith('#') || line.startsWith('>')) line = line.mid(1).trimmed();
            if (!line.isEmpty()) return line.left(80);
        }
    }
    return "Untitled " + Kind::title(kind);
}

bool Draft::isBlank() const {
    auto empty = [](const QString &v) { return v.trimmed().isEmpty(); };
    if (editUrl.isValid() && !editUrl.isEmpty()) return false;
    if (!attachments.isEmpty()) return false;
    for (const QString &v : {title, content, target, tags, location}) if (!empty(v)) return false;
    static const QStringList defaults = {"rating", "start", "p3k-content-type"};
    for (auto it = fields.begin(); it != fields.end(); ++it) if (!defaults.contains(it.key()) && !empty(it.value())) return false;
    for (const Leg &l : legs) for (const QString &v : {l.origin, l.destination, l.operatorName, l.number}) if (!empty(v)) return false;
    return true;
}

ContentFormat Draft::format() const {
    if (isHTML) return ContentFormat::Html;
    return fields.value("p3k-content-type") == "text/markdown" ? ContentFormat::Markdown : ContentFormat::Plain;
}
void Draft::setFormat(ContentFormat f) {
    isHTML = f == ContentFormat::Html;
    if (f == ContentFormat::Markdown) fields["p3k-content-type"] = "text/markdown";
    else if (fields.value("p3k-content-type") == "text/markdown") fields.remove("p3k-content-type");
}

QJsonObject Draft::toJson() const {
    QJsonObject f;
    for (auto it = fields.begin(); it != fields.end(); ++it) f[it.key()] = it.value();
    QJsonArray l, a;
    for (const Leg &leg : legs) l.append(leg.toJson());
    for (const Attachment &at : attachments) a.append(at.toJson());
    QJsonObject o{{"id", id}, {"kind", Kind::key(kind)}, {"title", title}, {"content", content}, {"isHTML", isHTML},
                  {"target", target}, {"tags", tags}, {"slug", slug}, {"visibility", visibility}, {"channel", channel},
                  {"syndication", J::strings(syndication)}, {"location", location}, {"published", published},
                  {"remoteDraft", remoteDraft}, {"fields", f}, {"legs", l}, {"attachments", a},
                  {"modified", modified.toUTC().toString(Qt::ISODateWithMs)}};
    if (!created.isEmpty()) o["created"] = created;
    if (position) o["position"] = *position;
    if (socialCopy) o["socialCopy"] = socialCopy->toJson();
    if (editUrl.isValid() && !editUrl.isEmpty()) o["editURL"] = editUrl.toString();
    if (accountUrl.isValid() && !accountUrl.isEmpty()) o["accountURL"] = accountUrl.toString();
    if (original) {
        QJsonObject orig;
        for (auto it = original->begin(); it != original->end(); ++it) orig[it.key()] = it.value();
        o["original"] = orig;
    }
    return o;
}

Draft Draft::fromJson(const QJsonObject &o) {
    Draft d;
    if (o.contains("id")) d.id = o["id"].toString();
    d.kind = Kind::fromKey(o["kind"].toString()).value_or(PostKind::Note);
    d.title = o["title"].toString(); d.content = o["content"].toString(); d.isHTML = o["isHTML"].toBool();
    d.target = o["target"].toString(); d.tags = o["tags"].toString(); d.slug = o["slug"].toString();
    d.visibility = o["visibility"].toString(); d.channel = o["channel"].toString();
    d.syndication = J::stringList(o["syndication"]);
    if (o.contains("socialCopy")) d.socialCopy = SocialCopy::fromJson(o["socialCopy"].toObject());
    d.location = o["location"].toString(); d.published = o["published"].toString(); d.remoteDraft = o["remoteDraft"].toBool();
    const QJsonObject f = o["fields"].toObject();
    for (auto it = f.begin(); it != f.end(); ++it) d.fields[it.key()] = it.value().toString();
    for (const QJsonValue &v : o["legs"].toArray()) d.legs << Leg::fromJson(v.toObject());
    for (const QJsonValue &v : o["attachments"].toArray()) d.attachments << Attachment::fromJson(v.toObject());
    if (o.contains("editURL")) d.editUrl = QUrl(o["editURL"].toString());
    if (o.contains("accountURL")) d.accountUrl = QUrl(o["accountURL"].toString());
    if (o.contains("original")) {
        QMap<QString, QString> orig;
        const QJsonObject og = o["original"].toObject();
        for (auto it = og.begin(); it != og.end(); ++it) orig[it.key()] = it.value().toString();
        d.original = orig;
    }
    const QDateTime m = QDateTime::fromString(o["modified"].toString(), Qt::ISODateWithMs);
    if (m.isValid()) d.modified = m;
    d.created = o["created"].toString();
    if (o["position"].isDouble()) d.position = o["position"].toDouble();
    return d;
}

// MARK: Preferences

QList<PostKind> Preferences::visibleKinds() const {
    QList<PostKind> out;
    for (PostKind k : Kind::all()) if (!hiddenKinds.contains(k)) out << k;
    return out;
}
std::optional<ContentFormat> Preferences::formatFor(PostKind k) const {
    return Format::fitted(formatOverrides.value(k, format), k);
}
QJsonObject Preferences::toJson() const {
    QJsonObject overrides;
    for (auto it = formatOverrides.begin(); it != formatOverrides.end(); ++it) overrides[Kind::key(it.key())] = Format::key(it.value());
    QJsonArray hidden;
    for (PostKind k : hiddenKinds) hidden.append(Kind::key(k));
    return {{"slugField", slugField}, {"syndicationField", syndicationField}, {"htmlContent", htmlContent}, {"weightUnit", weightUnit},
            {"format", Format::key(format)}, {"formatOverrides", overrides}, {"hiddenKinds", hidden}};
}
Preferences Preferences::fromJson(const QJsonObject &o) {
    Preferences p;
    p.slugField = o["slugField"].toString(p.slugField);
    p.syndicationField = o["syndicationField"].toString(p.syndicationField);
    p.htmlContent = o["htmlContent"].toBool(p.htmlContent);
    p.weightUnit = o["weightUnit"].toString(p.weightUnit);
    p.format = Format::fromKey(o["format"].toString()).value_or(p.format);
    const QJsonObject overrides = o["formatOverrides"].toObject();
    for (auto it = overrides.begin(); it != overrides.end(); ++it) {
        const auto k = Kind::fromKey(it.key()); const auto f = Format::fromKey(it.value().toString());
        if (k && f) p.formatOverrides[*k] = *f;
    }
    for (const QJsonValue &v : o["hiddenKinds"].toArray()) if (auto k = Kind::fromKey(v.toString())) p.hiddenKinds << *k;
    return p;
}

void prepareDraft(Draft &d, PostKind kind, const Preferences &prefs) {
    d.kind = kind;
    if (kind == PostKind::Itinerary && d.legs.isEmpty()) d.legs << Leg();
    if (kind == PostKind::Review && d.fields.value("rating").isEmpty()) d.fields["rating"] = "5";
    if (const auto f = prefs.formatFor(kind)) {
        const bool keep = Format::supported(kind).contains(d.format()) && !d.isBlank();
        d.setFormat(keep ? d.format() : *f);
    } else {
        d.setFormat(ContentFormat::Plain);
    }
}

// MARK: Account, Receipt

QJsonObject Account::toJson() const {
    return {{"me", me.toString()}, {"micropub", micropub.toString()}, {"tokenEndpoint", tokenEndpoint.toString()}, {"scope", scope}};
}
Account Account::fromJson(const QJsonObject &o) {
    Account a;
    a.me = QUrl(o["me"].toString()); a.micropub = QUrl(o["micropub"].toString());
    a.tokenEndpoint = QUrl(o["tokenEndpoint"].toString()); a.scope = o["scope"].toString(a.scope);
    return a;
}

Receipt Receipt::from(const Draft &d, const QUrl &url, const QDateTime &now) {
    Receipt r;
    r.title = d.displayTitle(); r.kind = d.kind; r.url = url; r.date = now;
    if (!d.editUrl.isEmpty()) r.status = "Updated";
    else if (d.remoteDraft) r.status = "Draft";
    else {
        const auto p = Dates::parseZoned(d.published);
        r.status = p && *p > now ? "Scheduled" : "Published";
    }
    return r;
}
QJsonObject Receipt::toJson() const {
    return {{"title", title}, {"kind", Kind::key(kind)}, {"url", url.toString()}, {"date", date.toUTC().toString(Qt::ISODate)}, {"status", status}};
}
Receipt Receipt::fromJson(const QJsonObject &o) {
    Receipt r;
    r.title = o["title"].toString(); r.kind = Kind::fromKey(o["kind"].toString()).value_or(PostKind::Note);
    r.url = QUrl(o["url"].toString()); r.date = QDateTime::fromString(o["date"].toString(), Qt::ISODate); r.status = o["status"].toString();
    return r;
}

// MARK: URLs and dates

namespace WebURL {
std::optional<QUrl> parse(const QString &value, QString *error) {
    const QUrl url(value.trimmed(), QUrl::StrictMode);
    const QString scheme = url.scheme().toLower();
    if (!url.isValid() || (scheme != "https" && scheme != "http") || url.host().isEmpty() || !url.userName().isEmpty() || !url.password().isEmpty()) {
        if (error) *error = "Enter a valid http or https URL.";
        return std::nullopt;
    }
    return url;
}
std::optional<QUrl> site(const QString &value, QString *error) {
    const QString input = value.trimmed();
    if (input.isEmpty() || input.contains(QRegularExpression("\\s"))) {
        if (error) *error = "Enter a valid http or https URL.";
        return std::nullopt;
    }
    auto url = parse(input.contains("://") ? input : "https://" + input, error);
    if (url && url->path().isEmpty()) url->setPath("/");
    return url;
}
}

namespace Dates {
static const QRegularExpression zoned("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:?\\d{2})$");
bool isZoned(const QString &value) { return parseZoned(value).has_value(); }
std::optional<QDateTime> parseZoned(const QString &value) {
    if (!zoned.match(value).hasMatch()) return std::nullopt;
    QDateTime d = QDateTime::fromString(value, Qt::ISODateWithMs);
    if (!d.isValid()) d = QDateTime::fromString(value, Qt::ISODate);
    if (!d.isValid()) return std::nullopt;
    return d;
}
std::optional<QDateTime> parseLoose(const QString &value) {
    if (auto z = parseZoned(value)) return z;
    for (const QString &fmt : {QString("yyyy-MM-dd HH:mm:ss"), QString("yyyy-MM-ddTHH:mm:ss"), QString("yyyy-MM-dd")}) {
        QDateTime d = QDateTime::fromString(value.left(fmt.size()), fmt);
        if (d.isValid()) { d.setTimeZone(QTimeZone::UTC); return d; }
    }
    QDateTime d = QDateTime::fromString(value, Qt::ISODate);
    if (d.isValid()) return d;
    // Feeds often get the weekday wrong, and Qt then rejects the whole date, so leave it out.
    QString rfc = value.trimmed();
    if (rfc.size() > 5 && rfc[3] == ',') rfc = rfc.mid(4).trimmed();
    d = QDateTime::fromString(rfc, Qt::RFC2822Date);
    if (d.isValid()) return d;
    return std::nullopt;
}
QString nowIso(const QDateTime &now) { return now.toOffsetFromUtc(now.offsetFromUtc()).toString(Qt::ISODate); }
}
