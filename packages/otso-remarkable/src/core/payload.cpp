#include "payload.h"
#include "json.h"
#include "text.h"
#include <QFile>
#include <QJsonArray>
#include <QRegularExpression>
#include <cmath>

namespace Payload {

static bool blank(const QString &s) { return s.trimmed().isEmpty(); }

static bool positive(const QString &s, double *out = nullptr) {
    bool ok = false;
    const double v = s.toDouble(&ok);
    if (out) *out = v;
    return ok && std::isfinite(v) && v > 0;
}

QString validate(const Draft &d) {
    auto hasPhoto = [&] {
        for (const Attachment &a : d.attachments) if (!a.isAudio()) return true;
        return !d.fields.value("photo-url").isEmpty();
    };
    QString err;
    switch (d.kind) {
    case PostKind::Note: if (blank(d.content)) return "Write something before publishing."; break;
    case PostKind::Photo: if (!hasPhoto()) return "Add a photo or drawing first."; break;
    case PostKind::Reply: case PostKind::Bookmark: case PostKind::Like: case PostKind::Repost:
        if (!WebURL::parse(d.target, &err)) return err;
        break;
    case PostKind::Article: if (d.attachments.isEmpty() && d.fields.value("photo-url").isEmpty() && blank(d.content)) return "Add content before publishing."; break;
    case PostKind::Code: if (blank(d.content)) return "Add content before publishing."; break;
    case PostKind::Event: {
        if (blank(d.title)) return "Give the event a name.";
        if (blank(d.fields.value("start"))) return "Choose an event start.";
        const auto s = Dates::parseZoned(d.fields.value("start")), e = Dates::parseZoned(d.fields.value("end"));
        if (s && e && *e < *s) return "The event end must follow its start.";
        break;
    }
    case PostKind::Review: {
        if (blank(d.fields.value("item-name"))) return QString::fromUtf8("Name the item you’re reviewing.");
        if (!WebURL::parse(d.fields.value("item-url"), &err)) return err;
        bool ok = false;
        const double r = d.fields.value("rating").toDouble(&ok);
        if (!ok || r < 1 || r > 5) return "Choose a rating from 1 to 5.";
        break;
    }
    case PostKind::Weight: if (!positive(d.fields.value("weight"))) return "Enter a positive weight."; break;
    case PostKind::Exercise:
        if (blank(d.fields.value("activity"))) return "Choose an activity.";
        if (!positive(d.fields.value("minutes"))) return "Enter a positive duration in minutes.";
        if (!d.fields.value("heartrate").isEmpty() && !positive(d.fields.value("heartrate"))) return "Enter a positive heart rate.";
        break;
    case PostKind::Itinerary:
        if (d.legs.isEmpty()) return "Add at least one travel leg.";
        for (const Leg &l : d.legs) {
            if (blank(l.origin)) return QString::fromUtf8("Enter each leg’s origin.");
            if (blank(l.destination)) return QString::fromUtf8("Enter each leg’s destination.");
            const auto dep = Dates::parseZoned(l.departure), arr = Dates::parseZoned(l.arrival);
            if (!dep || !arr || *arr < *dep) return "Enter valid departure and arrival times with time zone offsets, in travel order.";
        }
        break;
    }
    if (!d.published.isEmpty() && !Dates::isZoned(d.published)) return "Enter a publication date with a time zone.";
    return {};
}

static QString dataUri(const Attachment &a);

QStringList inlineIds(const QString &text) {
    static const QRegularExpression re(QRegularExpression::escape(AttachmentRef) + "([A-Za-z0-9-]+)");
    QStringList out;
    for (auto it = re.globalMatch(text); it.hasNext();) { const QString id = it.next().captured(1); if (!out.contains(id)) out << id; }
    return out;
}

QString resolveRefs(const QString &text, const Draft &d) {
    if (!text.contains(AttachmentRef)) return text;
    QString out = text;
    for (const Attachment &a : d.attachments) {
        if (!out.contains(AttachmentRef + keyOf(a))) continue;
        const QString url = a.remoteUrl.isEmpty() ? dataUri(a) : a.remoteUrl.toString();
        out.replace(AttachmentRef + a.id, url);
        out.replace(AttachmentRef + keyOf(a), url);
    }
    return out;
}

QString urlFor(const Draft &d, const QString &key) {
    if (key.startsWith("http://") || key.startsWith("https://")) return key;
    for (const Attachment &a : d.attachments) if (names(key, a)) return a.remoteUrl.toString();
    return {};
}

static QString altFor(const Draft &d, const QString &key) {
    for (const Attachment &a : d.attachments) if (names(key, a) && !a.alt.isEmpty()) return a.alt;
    // A picture in the text: the alt text written there.
    const QString target = key.startsWith("http") ? key : AttachmentRef + key;
    const QRegularExpression re("!\\[([^\\]]*)\\]\\(" + QRegularExpression::escape(target) + "\\)");
    const auto m = re.match(d.content);
    return m.hasMatch() ? m.captured(1) : QString();
}

static QJsonValue photoValue(const QString &url, const QString &alt) {
    if (alt.isEmpty()) return url;
    return QJsonObject{{"value", url}, {"alt", alt}};
}

QJsonArray photoProperty(const Draft &d) {
    QJsonArray out;
    if (d.kind == PostKind::Article) {
        // An article's pictures are in its text; the ones chosen for the social copies go in `photo`.
        for (const QString &key : d.fields.value("social-photos").split('\n', Qt::SkipEmptyParts)) {
            const QString url = urlFor(d, key.trimmed());
            if (!url.isEmpty()) out.append(photoValue(url, altFor(d, key.trimmed())));
        }
        return out;
    }
    const QStringList inlined = inlineIds(d.content);
    const QString featured = d.fields.value("featured");
    QList<const Attachment *> order;
    for (const Attachment &a : d.attachments) {
        if (a.isAudio() || a.remoteUrl.isEmpty()) continue;
        const bool main = names(featured, a);
        if (namesAny(inlined, a) && !main) continue;   // already shown in the text
        if (main) order.prepend(&a); else order.append(&a);
    }
    for (const Attachment *a : order) out.append(photoValue(a->remoteUrl.toString(), a->alt));
    return out;
}

static QString dataUri(const Attachment &a) {
    if (a.path.isEmpty()) return {};
    QFile f(a.path);
    if (!f.open(QIODevice::ReadOnly)) return {};
    return "data:" + a.mimeType + ";base64," + QString::fromLatin1(f.readAll().toBase64());
}

QString articleMarkdown(const Draft &d) {
    auto esc = [](QString v) { return v.replace("]", "\\]").replace("\n", " "); };
    QStringList parts{resolveRefs(d.content, d).trimmed()};
    const QStringList inlined = inlineIds(d.content), placed = d.fields.value("inline").split(' ', Qt::SkipEmptyParts);
    for (const Attachment &a : d.attachments) {
        // Pictures put in the text are there already; one put in the text and then deleted from it is left out.
        if (a.isAudio() || namesAny(inlined, a) || namesAny(placed, a)) continue;
        parts << "![" + esc(a.alt) + "](" + (a.remoteUrl.isEmpty() ? dataUri(a) : a.remoteUrl.toString()) + ")";
    }
    if (WebURL::parse(d.fields.value("photo-url"))) parts << "![](" + d.fields.value("photo-url") + ")";
    parts.removeAll(QString());
    return parts.join("\n\n");
}

QString articleHTML(const Draft &d) {
    QString html = d.content;
    html.remove(QRegularExpression("<img\\b[^>]*otso-attachment:[^>]*>", QRegularExpression::CaseInsensitiveOption));
    QString images;
    const QStringList placed = d.fields.value("inline").split(' ', Qt::SkipEmptyParts);
    for (const Attachment &a : d.attachments) {
        if (a.isAudio() || namesAny(placed, a)) continue;
        const QString src = a.remoteUrl.isEmpty() ? dataUri(a) : a.remoteUrl.toString();
        images += "<figure><img src=\"" + HTML::escape(src) + "\" alt=\"" + HTML::escape(a.alt) + "\"></figure>";
    }
    if (WebURL::parse(d.fields.value("photo-url"))) images += "<figure><img src=\"" + HTML::escape(d.fields.value("photo-url")) + "\" alt=\"\"></figure>";
    const int body = html.indexOf("</body>", 0, Qt::CaseInsensitive);
    if (body >= 0) html.insert(body, images); else html += images;
    return html;
}

QJsonObject create(const Draft &d, const Preferences &prefs, const std::optional<ThreadSupport> &thread, QString *error) {
    if (const QString problem = validate(d); !problem.isEmpty()) { if (error) *error = problem; return {}; }
    QJsonObject p;
    auto put = [&](const QString &key, const QString &value) { if (!value.isEmpty()) p[key] = J::one(value); };
    put("name", d.title);
    const bool markdown = !d.isHTML && d.fields.value("p3k-content-type") == "text/markdown" && Kind::isMarkdownKind(d.kind);
    const QString content = d.kind == PostKind::Article ? (markdown ? articleMarkdown(d) : articleHTML(d)) : resolveRefs(d.content, d);
    if (!content.isEmpty()) {
        if (d.isHTML && prefs.htmlContent) p["content"] = QJsonArray{QJsonObject{{"html", content}}};
        else p["content"] = J::one(content);
    }
    if (markdown && !content.isEmpty()) put("p3k-content-type", "text/markdown");
    QStringList tags;
    for (const QString &t : d.tags.split(',')) if (!t.trimmed().isEmpty()) tags << t.trimmed();
    if (!tags.isEmpty()) p["category"] = J::strings(tags);
    put(prefs.slugField, d.slug); put("visibility", d.visibility); put("p3k-channel", d.channel);
    put("location", d.location); put("published", d.published);
    if (d.remoteDraft) put("post-status", "draft");
    if ((d.visibility.isEmpty() || d.visibility == "public") && !d.syndication.isEmpty()) {
        p[prefs.syndicationField] = J::strings(d.syndication);
        if (thread && d.socialCopy && !d.socialCopy->isEmpty()) {
            const QString problem = Social::problem(*d.socialCopy, d.syndication, *thread);
            if (!problem.isEmpty()) { if (error) *error = problem; return {}; }
            const QJsonObject extra = Social::properties(*d.socialCopy, d.syndication, *thread);
            for (auto it = extra.begin(); it != extra.end(); ++it) p[it.key()] = it.value();
        }
    }
    const auto f = [&](const QString &k) { return d.fields.value(k); };
    switch (d.kind) {
    case PostKind::Reply: put("in-reply-to", d.target); put("rsvp", f("rsvp")); break;
    case PostKind::Bookmark: put("bookmark-of", d.target); put("summary", f("summary")); break;
    case PostKind::Like: put("like-of", d.target); break;
    case PostKind::Repost: put("repost-of", d.target); break;
    case PostKind::Event: {
        for (const QString &k : {"start", "end", "p3k-content-type", "slides", "slides-embed", "video-link", "video-embed"}) put(k, f(k));
        if (!f("conference-name").isEmpty())
            p["conference"] = QJsonArray{J::nested("h-event", {{"name", J::one(f("conference-name"))}, {"url", J::one(f("conference-url"))}})};
        if (!f("place-name").isEmpty()) {
            QJsonObject place{{"name", J::one(f("place-name"))}};
            for (const QString &k : {"street-address", "locality", "region", "country-name", "latitude", "longitude", "url"})
                if (!f("place-" + k).isEmpty()) place[k] = J::one(f("place-" + k));
            p["location"] = QJsonArray{J::nested("h-card", place)};
        }
        break;
    }
    case PostKind::Review:
        p["item"] = QJsonArray{J::nested("h-product", {{"name", J::one(f("item-name"))}, {"url", J::one(f("item-url"))}})};
        p["rating"] = QJsonArray{f("rating").toDouble() > 0 ? f("rating").toDouble() : 1.0};
        put("summary", f("summary"));
        break;
    case PostKind::Itinerary: {
        QJsonArray legs;
        for (const Leg &l : d.legs)
            legs.append(J::nested("h-leg", {{"transit-type", J::one(l.transitType)}, {"operator", J::one(l.operatorName)}, {"number", J::one(l.number)},
                                             {"origin", J::one(l.origin)}, {"destination", J::one(l.destination)},
                                             {"departure", J::one(l.departure)}, {"arrival", J::one(l.arrival)}}));
        p["itinerary"] = legs;
        break;
    }
    case PostKind::Code: put("p3k-content-type", "code/" + (f("language").isEmpty() ? QString("text") : f("language"))); break;
    case PostKind::Weight:
        p["weight"] = QJsonArray{J::nested("h-measure", {{"num", QJsonArray{f("weight").toDouble()}}, {"unit", J::one(prefs.weightUnit)}})};
        break;
    case PostKind::Exercise: {
        QJsonObject workout{{"activity", J::one(f("activity"))},
                            {"duration", QJsonArray{J::nested("h-measure", {{"num", QJsonArray{f("minutes").toDouble() * 60}}, {"unit", J::one("second")}})}}};
        bool ok = false;
        const double hr = f("heartrate").toDouble(&ok);
        if (ok) workout["heartrate"] = QJsonArray{J::nested("h-measure", {{"num", QJsonArray{hr}}, {"unit", J::one("bpm")}})};
        p["workout"] = QJsonArray{J::nested("h-workout", workout)};
        break;
    }
    default: break;
    }
    QStringList audio;
    for (const Attachment &a : d.attachments) if (a.isAudio() && !a.remoteUrl.isEmpty()) audio << a.remoteUrl.toString();
    if (!audio.isEmpty()) p["audio"] = J::strings(audio);
    QJsonArray photos = photoProperty(d);
    if (!f("photo-url").isEmpty() && d.kind != PostKind::Article) {
        QString err;
        if (!WebURL::parse(f("photo-url"), &err)) { if (error) *error = err; return {}; }
        photos.append(f("photo-url"));
    }
    if (!photos.isEmpty()) p["photo"] = photos;
    // The main picture, as metadata: `featured` (and first in `photo` for photo posts).
    if (const QString main = urlFor(d, f("featured")); !main.isEmpty()) put("featured", main);
    const QString type = d.kind == PostKind::Review ? "h-review" : d.kind == PostKind::Event ? "h-event" : "h-entry";
    return J::nested(type, p);
}

QMap<QString, QString> editableValues(const Draft &d) {
    QMap<QString, QString> values{{"name", d.title}, {"category", d.tags}};
    const QString key = Kind::targetProperty(d.kind);
    if (key.isEmpty() || Kind::hasEditableText(d.kind)) values["content"] = resolveRefs(d.content, d);
    if (!key.isEmpty()) values[key] = d.target;
    if (Kind::hasPhotoProperty(d.kind)) {
        QStringList photos;
        for (const Attachment &a : d.attachments)
            if (!a.isAudio()) photos << (a.remoteUrl.isEmpty() ? a.id : a.remoteUrl.toString()) + QChar(0x1F) + a.alt;
        values["photo"] = photos.join("\n");
    } else if (d.kind == PostKind::Article) {
        QStringList photos;
        for (const QJsonValue &v : photoProperty(d)) photos << (v.isString() ? v.toString() : v.toObject()["value"].toString());
        values["photo"] = photos.join("\n");
    }
    // The main picture (metadata); compared like the rest, so choosing one on a published post updates it.
    values["featured"] = urlFor(d, d.fields.value("featured"));
    return values;
}

QJsonObject update(const Draft &d, const Preferences &prefs, QString *error) {
    auto fail = [&](const QString &m) { if (error) *error = m; return QJsonObject(); };
    if (d.editUrl.isEmpty()) return fail("No post URL to update.");
    if (!Kind::isEditable(d.kind)) return fail("This post type does not support updating.");
    QString err;
    if (!Kind::targetProperty(d.kind).isEmpty() && !WebURL::parse(d.target, &err)) return fail(err);
    const QMap<QString, QString> original = d.original.value_or(QMap<QString, QString>());
    QJsonObject replace;
    QStringList removed;
    const QMap<QString, QString> values = editableValues(d);
    for (auto it = values.begin(); it != values.end(); ++it) {
        const QString &k = it.key(), &value = it.value();
        if (value == original.value(k)) continue;
        // With no baseline (an edit that came from another device) an empty value can't be told apart from
        // one cleared here, so it is removed: the phone apps do the same.
        if (value.trimmed().isEmpty()) { if (!d.original || !original.value(k).isEmpty()) removed << k; continue; }
        if (k == "photo") {
            for (const Attachment &a : d.attachments)
                if (!a.isAudio() && a.remoteUrl.isEmpty()) return fail(QString::fromUtf8("Your site has no media endpoint, so photos can’t be added to a post that’s already published."));
            replace[k] = photoProperty(d);
        } else if (k == "category") {
            QStringList tags;
            for (const QString &t : value.split(',')) if (!t.trimmed().isEmpty()) tags << t.trimmed();
            replace[k] = J::strings(tags);
        } else if (k == "content") {
            if (d.isHTML) replace[k] = QJsonArray{QJsonObject{{"html", value}}};
            else {
                replace[k] = J::one(value);
                if (d.kind == PostKind::Code) replace["p3k-content-type"] = J::one("code/" + (d.fields.value("language").isEmpty() ? QString("text") : d.fields.value("language")));
                else if (!d.fields.value("p3k-content-type").isEmpty()) replace["p3k-content-type"] = J::one(d.fields.value("p3k-content-type"));
            }
        } else replace[k] = J::one(value);
    }
    // Places ticked under "Also post to" that the post hasn't gone to yet: syndicated with the update.
    const bool sendCopies = !d.syndication.isEmpty() && (d.visibility.isEmpty() || d.visibility == "public");
    if (replace.isEmpty() && removed.isEmpty() && !sendCopies) return fail("Nothing has changed.");
    QJsonObject body{{"action", "update"}, {"url", d.editUrl.toString()}};
    if (!replace.isEmpty()) body["replace"] = replace;
    if (!removed.isEmpty()) body["delete"] = J::strings(removed);
    if (sendCopies) body[prefs.syndicationField] = J::strings(d.syndication);
    return body;
}

QJsonObject syndicate(const QUrl &url, const QStringList &targets, const QMap<QString, QString> &texts, const QString &clearing,
                      const Preferences &prefs, QString *error) {
    if (targets.isEmpty()) { if (error) *error = "Choose where to syndicate."; return {}; }
    QJsonObject body{{"action", "update"}, {"url", url.toString()}, {prefs.syndicationField, J::strings(targets)}};
    QJsonObject written;
    for (auto it = texts.begin(); it != texts.end(); ++it)
        if (targets.contains(it.key()) && !it.value().trimmed().isEmpty()) written[it.key()] = it.value();
    if (!written.isEmpty()) body["mp-syndicate-text"] = written;
    if (!clearing.isEmpty()) body["delete"] = QJsonArray{clearing};
    return body;
}

QJsonObject syndicateThread(const QUrl &url, const QStringList &targets, const QStringList &thread, const ThreadSupport &support,
                            const Preferences &prefs, QString *error) {
    auto fail = [&](const QString &m) { if (error) *error = m; return QJsonObject(); };
    if (targets.isEmpty()) return fail("Choose where to syndicate.");
    QStringList posts;
    for (const QString &p : thread) if (!p.trimmed().isEmpty()) posts << p.trimmed();   // blank posts are left out
    if (posts.isEmpty()) return fail("The thread needs some text.");
    if (posts.size() > support.maxPosts) return fail(QString("A thread can have at most %1 posts.").arg(support.maxPosts));
    return {{"action", "update"}, {"url", url.toString()}, {prefs.syndicationField, J::strings(targets)},
            {"replace", QJsonObject{{support.property, J::strings(posts)}}}};
}

static void flatten(const QString &name, const QJsonValue &value, QList<std::pair<QString, QString>> &pairs) {
    if (value.isString()) pairs.append({name, value.toString()});
    else if (value.isDouble()) {
        const double n = value.toDouble();
        pairs.append({name, n == std::floor(n) ? QString::number(qint64(n)) : QString::number(n)});
    } else if (value.isArray()) {
        const QJsonArray items = value.toArray();
        for (const QJsonValue &item : items) flatten(items.size() == 1 ? name : name + "[]", item, pairs);
    } else if (value.isObject()) {
        const QJsonObject o = value.toObject();
        for (auto it = o.begin(); it != o.end(); ++it) flatten(name + "[" + it.key() + "]", it.value(), pairs);
    }
}

QList<std::pair<QString, QString>> formPairs(const Draft &d, const QJsonObject &payload) {
    QList<std::pair<QString, QString>> pairs{{"h", d.kind == PostKind::Event ? "event" : d.kind == PostKind::Review ? "review" : "entry"}};
    const QJsonObject properties = payload["properties"].toObject();
    for (auto it = properties.begin(); it != properties.end(); ++it) flatten(it.key(), it.value(), pairs);
    return pairs;
}
}
