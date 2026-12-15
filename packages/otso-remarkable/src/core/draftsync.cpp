#include "draftsync.h"
#include <QCryptographicHash>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QUuid>

namespace DraftExport {

static QString shortId(const QString &id) { return id.left(8).toLower(); }

QString normalizeFolder(const QString &folder) {
    QStringList parts;
    for (const QString &p : folder.split('/')) {
        const QString t = p.trimmed();
        if (!t.isEmpty() && t != "." && t != "..") parts << t;
    }
    return parts.join('/');
}

QString slug(const QString &value) {
    // Accents dropped, lower case, ASCII letters and digits; anything else becomes one hyphen. At most 50.
    const QString folded = value.normalized(QString::NormalizationForm_KD).toLower();
    QString out;
    for (const QChar c : folded) {
        if (c.category() == QChar::Mark_NonSpacing) continue;
        if (c.unicode() < 128 && c.isLetterOrNumber()) out += c;
        else if (!out.isEmpty() && !out.endsWith('-')) out += '-';
        if (out.size() >= 50) break;
    }
    while (out.startsWith('-')) out.remove(0, 1);
    while (out.endsWith('-')) out.chop(1);
    return out;
}

QString extension(const Attachment &a) {
    const QString named = QFileInfo(a.filename).suffix().toLower();
    static const QRegularExpression plain("^[a-z0-9]+$");
    if (!named.isEmpty() && plain.match(named).hasMatch()) return named;
    const QString m = a.mimeType.toLower();
    if (m == "image/jpeg") return "jpg";
    if (m == "image/png") return "png";
    if (m == "image/heic") return "heic";
    if (m == "image/gif") return "gif";
    if (m == "audio/mp4" || m == "audio/m4a" || m == "audio/x-m4a") return "m4a";
    return "bin";
}

Paths paths(const Draft &d, const QString &folder) {
    const QString prefix = folder.isEmpty() ? QString() : folder + "/";
    const QString s = shortId(d.id);
    // Named by title only: a name from the body would change, and move the file, with each edit.
    const QString titled = slug(d.title);
    const QString name = titled.isEmpty() ? Kind::key(d.kind) : titled;
    Paths p;
    for (const Attachment &a : d.attachments) p.attachments << prefix + "media/" + s + "-" + shortId(a.id) + "." + extension(a);
    // Dated by the day the draft was started (a published post's own date when editing one), so the
    // folder sorts by date. Drafts from before the date was kept keep their names.
    const QString when = !d.editUrl.isEmpty() && !d.published.isEmpty() ? d.published : d.created;
    static const QRegularExpression day("^\\d{4}-\\d{2}-\\d{2}");
    const QString dated = day.match(when).hasMatch() ? when.left(10) + "-" : QString();
    p.markdown = prefix + dated + name + "-" + s + ".md";
    return p;
}

// A double-quoted YAML string, escaped as JSON strings are (which YAML accepts). Slashes stay as they are.
QString quote(const QString &value) {
    QString out = "\"";
    for (const QChar c : value) {
        switch (c.unicode()) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        default:
            if (c.unicode() < 0x20) out += QString("\\u%1").arg(int(c.unicode()), 4, 16, QChar(u'0'));
            else out += c;
        }
    }
    return out + "\"";
}

QString markdown(const Draft &d, const QStringList &attachmentFiles) {
    QStringList lines{"---", "type: " + Kind::key(d.kind)};
    auto add = [&](const QString &key, const QString &value) { if (!value.trimmed().isEmpty()) lines << key + ": " + quote(value); };
    add("title", d.title);
    add("target", d.target);
    QStringList tags;
    for (const QString &t : d.tags.split(',')) if (!t.trimmed().isEmpty()) tags << quote(t.trimmed());
    if (!tags.isEmpty()) lines << "tags: [" + tags.join(", ") + "]";
    add("slug", d.slug);
    add("published", d.published);
    add("visibility", d.visibility);
    add("channel", d.channel);
    add("location", d.location);
    if (!d.syndication.isEmpty()) {
        QStringList s;
        for (const QString &u : d.syndication) s << quote(u);
        lines << "syndicate-to: [" + s.join(", ") + "]";
    }
    if (d.remoteDraft) lines << "post-status: draft";
    if (d.isHTML) lines << "html: true";
    QStringList fields;
    for (auto it = d.fields.begin(); it != d.fields.end(); ++it)
        if (!it.value().isEmpty()) fields << "  " + quote(it.key()) + ": " + quote(it.value());
    if (!fields.isEmpty()) lines << "fields:" << fields;
    if (!d.legs.isEmpty()) {
        lines << "legs:";
        for (const Leg &l : d.legs) {
            QStringList values;
            const QList<std::pair<QString, QString>> pairs{{"transit-type", l.transitType}, {"operator", l.operatorName}, {"number", l.number},
                                                         {"origin", l.origin}, {"destination", l.destination}, {"departure", l.departure}, {"arrival", l.arrival}};
            for (const auto &[k, v] : pairs) if (!v.isEmpty()) values << quote(k) + ": " + quote(v);
            lines << "  - {" + values.join(", ") + "}";
        }
    }
    if (!d.attachments.isEmpty()) {
        const QStringList files = attachmentFiles.size() == d.attachments.size() ? attachmentFiles : paths(d, {}).attachments;
        lines << "attachments:";
        for (int i = 0; i < d.attachments.size(); ++i) {
            const Attachment &a = d.attachments[i];
            lines << "  - file: " + quote(files[i]);
            lines << "    type: " + quote(a.mimeType);
            if (!a.alt.isEmpty()) lines << "    alt: " + quote(a.alt);
            if (a.remoteUrl.isValid() && !a.remoteUrl.isEmpty()) lines << "    url: " + quote(a.remoteUrl.toString());
        }
    }
    if (d.editUrl.isValid() && !d.editUrl.isEmpty()) add("edits", d.editUrl.toString());
    if (d.accountUrl.isValid() && !d.accountUrl.isEmpty()) add("site", d.accountUrl.toString());
    lines << "---";
    QString body = d.content;
    while (body.startsWith('\n') || body.startsWith('\r')) body.remove(0, 1);
    while (body.endsWith('\n') || body.endsWith('\r')) body.chop(1);
    return lines.join('\n') + "\n" + (body.isEmpty() ? QString() : "\n" + body + "\n");
}

QString digest(const QString &markdown) {
    return QString::fromLatin1(QCryptographicHash::hash(markdown.toUtf8(), QCryptographicHash::Sha256).toHex());
}

// A YAML scalar as written above: a JSON string, a JSON array or object, or a bare word.
static QJsonValue scalar(const QString &raw) {
    const QString v = raw.trimmed();
    if (v.startsWith('"') || v.startsWith('[') || v.startsWith('{')) {
        const QJsonDocument doc = QJsonDocument::fromJson(("[" + v + "]").toUtf8());
        if (doc.isArray() && !doc.array().isEmpty()) return doc.array().first();
    }
    if (v.startsWith('\'') && v.endsWith('\'') && v.size() >= 2) return v.mid(1, v.size() - 2).replace("''", "'");
    return v;
}
static QString text(const QJsonValue &v) { return v.isString() ? v.toString() : v.isDouble() ? QString::number(v.toDouble()) : v.isBool() ? (v.toBool() ? "true" : "false") : QString(); }
static QStringList list(const QJsonValue &v) {
    QStringList out;
    if (v.isArray()) for (const QJsonValue &x : v.toArray()) out << text(x);
    else if (!text(v).isEmpty()) out << text(v).split(',', Qt::SkipEmptyParts);
    for (QString &s : out) s = s.trimmed();
    return out;
}

std::optional<Draft> parse(const QString &source, QStringList *files) {
    QString md = source;
    md.replace("\r\n", "\n");
    if (!md.startsWith("---\n")) return std::nullopt;
    const int end = md.indexOf("\n---", 3);
    if (end < 0) return std::nullopt;
    const QStringList lines = md.mid(4, end - 4).split('\n');
    QString body = md.mid(end + 4);
    if (body.startsWith('\n')) body.remove(0, 1);
    while (body.startsWith('\n')) body.remove(0, 1);
    while (body.endsWith('\n')) body.chop(1);

    Draft d;
    d.content = body;
    QString section;
    Attachment *current = nullptr;
    QStringList attachmentFiles;
    static const QRegularExpression keyValue("^([A-Za-z0-9_-]+):\\s*(.*)$");
    for (const QString &line : lines) {
        if (line.trimmed().isEmpty()) continue;
        const bool nested = line.startsWith(' ');
        if (!nested) {
            section.clear(); current = nullptr;
            const auto m = keyValue.match(line);
            if (!m.hasMatch()) continue;
            const QString key = m.captured(1), raw = m.captured(2);
            if (raw.isEmpty()) { section = key; continue; }
            const QJsonValue v = scalar(raw);
            if (key == "type") { if (const auto k = Kind::fromKey(text(v))) d.kind = *k; }
            else if (key == "title") d.title = text(v);
            else if (key == "target") d.target = text(v);
            else if (key == "tags") d.tags = list(v).join(", ");
            else if (key == "slug") d.slug = text(v);
            else if (key == "published") d.published = text(v);
            else if (key == "visibility") d.visibility = text(v);
            else if (key == "channel") d.channel = text(v);
            else if (key == "location") d.location = text(v);
            else if (key == "syndicate-to") d.syndication = list(v);
            else if (key == "post-status") d.remoteDraft = text(v) == "draft";
            else if (key == "html") d.isHTML = text(v) == "true";
            else if (key == "edits") d.editUrl = QUrl(text(v));
            else if (key == "site") d.accountUrl = QUrl(text(v));
            continue;
        }
        const QString t = line.trimmed();
        if (section == "fields") {
            // "key": "value"
            const QJsonDocument doc = QJsonDocument::fromJson(("{" + t + "}").toUtf8());
            const QJsonObject o = doc.object();
            for (auto it = o.begin(); it != o.end(); ++it) d.fields[it.key()] = text(it.value());
        } else if (section == "legs" && t.startsWith("- ")) {
            const QJsonObject o = scalar(t.mid(2)).toObject();
            Leg l;
            l.transitType = o["transit-type"].toString(l.transitType); l.operatorName = o["operator"].toString(); l.number = o["number"].toString();
            l.origin = o["origin"].toString(); l.destination = o["destination"].toString();
            l.departure = o["departure"].toString(); l.arrival = o["arrival"].toString();
            d.legs << l;
        } else if (section == "attachments") {
            QString item = t;
            if (item.startsWith("- ")) {
                d.attachments << Attachment();
                current = &d.attachments.last();
                current->id = QUuid::createUuid().toString(QUuid::WithoutBraces);
                attachmentFiles << QString();
                item = item.mid(2);
            }
            if (!current) continue;
            const auto m = keyValue.match(item);
            if (!m.hasMatch()) continue;
            const QString v = text(scalar(m.captured(2)));
            if (m.captured(1) == "file") { attachmentFiles.last() = v; current->filename = QFileInfo(v).fileName(); }
            else if (m.captured(1) == "type") current->mimeType = v;
            else if (m.captured(1) == "alt") current->alt = v;
            else if (m.captured(1) == "url") current->remoteUrl = QUrl(v);
        }
    }
    if (files) *files = attachmentFiles;
    return d;
}
}

// MARK: Mirror

QJsonObject DraftMirror::Entry::toJson() const {
    QJsonObject f, a;
    for (auto it = files.begin(); it != files.end(); ++it) f[it.key()] = it.value();
    for (auto it = attachmentPaths.begin(); it != attachmentPaths.end(); ++it) a[it.key()] = it.value();
    QJsonObject o{{"digest", digest}, {"files", f}};
    if (!markdownPath.isEmpty()) o["markdown"] = markdownPath;
    if (!a.isEmpty()) o["attachments"] = a;
    if (synced.isValid()) o["synced"] = synced.toUTC().toString(Qt::ISODate);
    return o;
}

DraftMirror::Entry DraftMirror::Entry::fromJson(const QJsonObject &o) {
    Entry e;
    e.digest = o["digest"].toString();
    const QJsonObject f = o["files"].toObject(), a = o["attachments"].toObject();
    for (auto it = f.begin(); it != f.end(); ++it) e.files[it.key()] = it.value().toString();
    for (auto it = a.begin(); it != a.end(); ++it) e.attachmentPaths[it.key()] = it.value().toString();
    e.markdownPath = o["markdown"].toString();
    e.synced = QDateTime::fromString(o["synced"].toString(), Qt::ISODate);
    return e;
}

QJsonObject DraftMirror::toJson() const {
    QJsonObject d;
    for (auto it = drafts.begin(); it != drafts.end(); ++it) d[it.key()] = it.value().toJson();
    return {{"repository", repository}, {"folder", folder}, {"drafts", d}};
}

DraftMirror DraftMirror::fromJson(const QJsonObject &o) {
    DraftMirror m;
    m.repository = o["repository"].toString();
    m.folder = DraftExport::normalizeFolder(o["folder"].toString());
    const QJsonObject d = o["drafts"].toObject();
    for (auto it = d.begin(); it != d.end(); ++it) m.drafts[it.key()] = Entry::fromJson(it.value().toObject());
    return m;
}

DraftExport::Paths DraftMirror::pathsFor(const Draft &d) const {
    DraftExport::Paths p = DraftExport::paths(d, folder);
    const auto it = drafts.find(d.id);
    if (it == drafts.end()) return p;
    if (!it->markdownPath.isEmpty()) p.markdown = it->markdownPath;
    for (int i = 0; i < d.attachments.size(); ++i)
        if (it->attachmentPaths.contains(d.attachments[i].id)) p.attachments[i] = it->attachmentPaths[d.attachments[i].id];
    return p;
}

QString DraftMirror::markdownFor(const Draft &d) const {
    const QString prefix = folder.isEmpty() ? QString() : folder + "/";
    QStringList relative;
    for (const QString &p : pathsFor(d).attachments) relative << (p.startsWith(prefix) ? p.mid(prefix.size()) : p);
    return DraftExport::markdown(d, relative);
}

void DraftMirror::moved(const QString &from, const QString &to) {
    auto find = [this](const QString &id) {
        for (auto it = drafts.begin(); it != drafts.end(); ++it) if (it.key().compare(id, Qt::CaseInsensitive) == 0) return it.key();
        return QString();
    };
    const QString source = find(from), target = find(to);
    if (source.isEmpty() || source == target) return;
    if (!target.isEmpty() && !drafts[target].files.isEmpty()) return;
    if (!target.isEmpty()) drafts.remove(target);
    drafts[to] = drafts.take(source);
}

QList<DraftMirror::Step> DraftMirror::plan(const QList<Draft> &list) const {
    QList<Step> steps;
    QSet<QString> kept;
    for (const Draft &d : list) {
        kept.insert(d.id);
        const Entry entry = drafts.value(d.id);
        const QString md = markdownFor(d);
        const QString digest = DraftExport::digest(md);
        const DraftExport::Paths paths = pathsFor(d);
        Step s{d.id, d.displayTitle(), {}, {}, digest};
        // Attachments never change once added, so only new ones are sent.
        for (int i = 0; i < d.attachments.size(); ++i)
            if (!entry.files.contains(paths.attachments[i]) && !d.attachments[i].path.isEmpty())
                s.writes << Write{paths.attachments[i], d.attachments[i].path, {}};
        if (digest != entry.digest || !entry.files.contains(paths.markdown)) s.writes << Write{paths.markdown, {}, md.toUtf8()};
        QSet<QString> current(paths.attachments.begin(), paths.attachments.end());
        current.insert(paths.markdown);
        for (auto it = entry.files.begin(); it != entry.files.end(); ++it)
            if (!current.contains(it.key())) s.removals << Removal{it.key(), it.value()};
        if (!s.writes.isEmpty() || !s.removals.isEmpty()) steps << s;
    }
    for (auto it = drafts.begin(); it != drafts.end(); ++it) {
        if (kept.contains(it.key()) || it->files.isEmpty()) continue;
        Step s{it.key(), {}, {}, {}, {}};
        for (auto f = it->files.begin(); f != it->files.end(); ++f) {
            s.removals << Removal{f.key(), f.value()};
            if (f.key().endsWith(".md")) s.title = QFileInfo(f.key()).fileName();
        }
        steps << s;
    }
    return steps;
}

void DraftMirror::finished(const Step &step) {
    if (step.removesDraft()) { drafts.remove(step.id); return; }
    drafts[step.id].digest = step.digest;
    drafts[step.id].synced = QDateTime::currentDateTimeUtc();
}

DraftMirror::Pull DraftMirror::reconcile(const QMap<QString, QString> &remote, const QList<Draft> &list, const QDateTime &now) const {
    Pull out;
    QMap<QString, QString> owner;   // markdown path -> local id
    for (auto it = drafts.begin(); it != drafts.end(); ++it)
        for (auto f = it->files.begin(); f != it->files.end(); ++f) if (f.key().endsWith(".md")) owner[f.key()] = it.key();
    QMap<QString, const Draft *> byId;
    for (const Draft &d : list) byId[d.id] = &d;
    auto changedHere = [&](const QString &id) {
        const Draft *d = byId.value(id);
        return d && DraftExport::digest(markdownFor(*d)) != drafts.value(id).digest;
    };
    for (auto it = remote.begin(); it != remote.end(); ++it) {
        const QString id = owner.value(it.key());
        if (id.isEmpty()) { out.imports << it.key(); continue; }
        if (drafts.value(id).files.value(it.key()) == it.value()) continue;
        if (!byId.contains(id)) continue;    // deleted here: the push removes the file
        if (changedHere(id)) out.conflicts << it.key(); else out.updates[id] = it.key();
    }
    for (auto it = owner.begin(); it != owner.end(); ++it) {
        if (remote.contains(it.key()) || !byId.contains(it.value())) continue;
        // A file just written may not be listed yet: leave recent ones alone.
        const QDateTime synced = drafts.value(it.value()).synced;
        if (synced.isValid() && synced.secsTo(now) < 180) continue;
        if (changedHere(it.value())) out.forget << it.value(); else out.deletions << it.value();
    }
    return out;
}
