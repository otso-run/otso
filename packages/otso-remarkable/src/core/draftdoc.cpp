#include "draftdoc.h"
#include "draftsync.h"
#include "otso_automerge.h"
#include <QDateTime>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTimeZone>

DraftDoc::DraftDoc() : m_doc(otso_doc_new()) {}
DraftDoc::~DraftDoc() { otso_doc_free(m_doc); }

DraftDoc &DraftDoc::operator=(DraftDoc &&other) noexcept {
    if (this != &other) {
        otso_doc_free(m_doc);
        m_doc = other.m_doc;
        other.m_doc = nullptr;
    }
    return *this;
}

std::optional<DraftDoc> DraftDoc::load(const QByteArray &bytes) {
    OtsoDoc *doc = otso_doc_load(reinterpret_cast<const uint8_t *>(bytes.constData()), size_t(bytes.size()));
    if (!doc) return std::nullopt;
    return DraftDoc(doc);
}

DraftDoc DraftDoc::fork() const { return DraftDoc(otso_doc_fork(m_doc)); }

QByteArray DraftDoc::save() const {
    size_t len = 0;
    uint8_t *data = otso_doc_save(m_doc, &len);
    QByteArray out(reinterpret_cast<const char *>(data), qsizetype(len));
    otso_bytes_free(data, len);
    return out;
}

bool DraftDoc::merge(DraftDoc &other) { return otso_doc_merge(m_doc, other.m_doc) == 0; }

static QString takeString(char *s) {
    if (!s) return {};
    const QString out = QString::fromUtf8(s);
    otso_string_free(s);
    return out;
}

QStringList DraftDoc::heads() const {
    QStringList out;
    for (const QJsonValue &v : QJsonDocument::fromJson(takeString(otso_doc_heads(m_doc)).toUtf8()).array()) out << v.toString();
    return out;
}

bool DraftDoc::write(const Draft &draft, qint64 now) const {
    const QByteArray json = QJsonDocument(DraftDocs::json(draft)).toJson(QJsonDocument::Compact);
    return otso_doc_write(m_doc, json.constData(), now) == 1;
}

void DraftDoc::markDeleted(qint64 now) const { otso_doc_delete(m_doc, now); }
void DraftDoc::revive(qint64 now) const { otso_doc_revive(m_doc, now); }
bool DraftDoc::isDeleted() const { return otso_doc_is_deleted(m_doc) == 1; }
bool DraftDoc::isEmpty() const { return otso_doc_is_empty(m_doc) == 1; }

QString DraftDoc::cursor(int index) const {
    char *s = otso_doc_cursor(m_doc, index);
    if (!s) return {};
    const QString out = QString::fromUtf8(s);
    otso_string_free(s);
    return out;
}

int DraftDoc::cursorIndex(const QString &cursor, int index) const {
    const QByteArray c = cursor.toUtf8();
    return int(otso_doc_cursor_index(m_doc, cursor.isEmpty() ? nullptr : c.constData(), index));
}

qint64 DraftDoc::modified() const {
    const QString s = takeString(otso_doc_read(m_doc));
    return s.isEmpty() ? 0 : qint64(QJsonDocument::fromJson(s.toUtf8()).object()["modified"].toDouble());
}

qint64 DraftDoc::created() const {
    const QString s = takeString(otso_doc_read(m_doc));
    return s.isEmpty() ? 0 : qint64(QJsonDocument::fromJson(s.toUtf8()).object()["created"].toDouble());
}

static QString text(const QJsonValue &v) {
    return v.isString() ? v.toString() : v.isDouble() ? QString::number(v.toDouble()) : v.isBool() ? (v.toBool() ? "true" : "false") : QString();
}

static QStringList strings(const QJsonValue &v) {
    QStringList out;
    if (v.isArray()) {
        for (const QJsonValue &item : v.toArray()) if (!text(item).trimmed().isEmpty()) out << text(item).trimmed();
    } else {
        for (const QString &item : text(v).split(',')) if (!item.trimmed().isEmpty()) out << item.trimmed();
    }
    return out;
}

// A picture added on another device: only its address travels, until it is uploaded there. Its id comes
// from the 8 characters that name it in the file, so the same picture keeps the same id everywhere.
static QString attachmentId(const QString &file) {
    const QString name = file.section('/', -1).section('.', 0, 0);
    // Its case is kept: the draft's text and fields name the picture by these characters, and match exactly.
    const QString suffix = name.section('-', -1);
    return suffix.size() == 8 ? suffix + "-0000-4000-8000-000000000000" : suffix;
}

std::optional<Draft> DraftDoc::read(const QString &id, const Draft *local) const {
    const QString s = takeString(otso_doc_read(m_doc));
    if (s.isEmpty()) return std::nullopt;
    const QJsonObject o = QJsonDocument::fromJson(s.toUtf8()).object();
    const QJsonObject meta = o["meta"].toObject();
    auto value = [&](const char *key) { return text(meta[key]); };

    Draft d = local ? *local : Draft();
    d.id = o["id"].toString().isEmpty() ? id : o["id"].toString();
    d.kind = Kind::fromKey(o["type"].toString()).value_or(PostKind::Note);
    d.title = o["title"].toString();
    d.content = o["body"].toString();
    d.isHTML = meta["html"].isBool() ? meta["html"].toBool() : value("html") == "true";
    d.target = value("target");
    d.tags = strings(meta["tags"]).join(", ");
    d.slug = value("slug");
    d.visibility = value("visibility");
    d.channel = value("channel");
    d.syndication = strings(meta["syndicate-to"]);
    d.location = value("location");
    d.published = value("published");
    d.remoteDraft = value("post-status") == "draft";
    d.fields.clear();
    const QJsonObject fields = meta["fields"].toObject();
    for (auto it = fields.begin(); it != fields.end(); ++it) if (!text(it.value()).isEmpty()) d.fields[it.key()] = text(it.value());
    d.legs.clear();
    for (const QJsonValue &v : meta["legs"].toArray()) {
        const QJsonObject l = v.toObject();
        Leg leg;
        leg.transitType = text(l["transit-type"]).isEmpty() ? QStringLiteral("air") : text(l["transit-type"]);
        leg.operatorName = text(l["operator"]);
        leg.number = text(l["number"]);
        leg.origin = text(l["origin"]);
        leg.destination = text(l["destination"]);
        leg.departure = text(l["departure"]);
        leg.arrival = text(l["arrival"]);
        d.legs << leg;
    }
    QMap<QString, Attachment> localFiles;
    if (local) {
        const QStringList files = DraftExport::paths(*local, {}).attachments;
        for (int i = 0; i < files.size() && i < local->attachments.size(); ++i) localFiles[files[i]] = local->attachments[i];
    }
    d.attachments.clear();
    for (const QJsonValue &v : meta["attachments"].toArray()) {
        const QJsonObject a = v.toObject();
        const QString file = text(a["file"]);
        if (file.isEmpty()) continue;
        Attachment att;
        if (localFiles.contains(file)) {
            att = localFiles[file];
        } else {
            att.id = attachmentId(file);
            att.filename = file.section('/', -1);
            att.mimeType = text(a["type"]).isEmpty() ? QStringLiteral("application/octet-stream") : text(a["type"]);
        }
        att.alt = text(a["alt"]);
        if (!text(a["url"]).isEmpty()) att.remoteUrl = QUrl(text(a["url"]));
        d.attachments << att;
    }
    // A device that doesn't know custom social text leaves the key out: the tablet's own copy is kept then.
    if (meta["social-copy"].isObject()) {
        const QJsonObject c = meta["social-copy"].toObject();
        if (c.isEmpty()) d.socialCopy.reset();
    }
    if (meta["social-copy"].isObject() && !meta["social-copy"].toObject().isEmpty()) {
        const QJsonObject c = meta["social-copy"].toObject();
        SocialCopy copy;
        for (const QJsonValue &v : c["shared"].toArray()) copy.shared << text(v);
        const QJsonObject targets = c["targets"].toObject();
        for (auto it = targets.begin(); it != targets.end(); ++it) {
            QStringList posts;
            for (const QJsonValue &v : it.value().toArray()) posts << text(v);
            copy.targets[it.key()] = posts;
        }
        copy.separate = c["separate"].toBool();
        copy.linkBack = c["link-back"].isBool() ? c["link-back"].toBool() : true;
        d.socialCopy = copy;
    }
    d.editUrl = value("edits").isEmpty() ? QUrl() : QUrl(value("edits"));
    d.accountUrl = value("site").isEmpty() ? QUrl() : QUrl(value("site"));
    const qint64 modified = qint64(o["modified"].toDouble());
    if (modified > 0) d.modified = QDateTime::fromMSecsSinceEpoch(modified, QTimeZone::UTC);
    if (d.created.isEmpty() && o["created"].toDouble() > 0)
        d.created = QDateTime::fromMSecsSinceEpoch(qint64(o["created"].toDouble())).toOffsetFromUtc(QDateTime::currentDateTime().offsetFromUtc()).toString(Qt::ISODate);
    if (o["position"].isDouble()) d.position = o["position"].toDouble();
    return d;
}

DraftSyncState::DraftSyncState() : m_state(otso_sync_new()) {}
DraftSyncState::~DraftSyncState() { otso_sync_free(m_state); }
void DraftSyncState::reset() { otso_sync_free(m_state); m_state = otso_sync_new(); }

QByteArray DraftSyncState::generate(const DraftDoc &doc) {
    size_t len = 0;
    uint8_t *data = otso_sync_generate(doc.raw(), m_state, &len);
    if (!data) return {};
    QByteArray out(reinterpret_cast<const char *>(data), qsizetype(len));
    otso_bytes_free(data, len);
    return out;
}

bool DraftSyncState::receive(const DraftDoc &doc, const QByteArray &message) {
    return otso_sync_receive(doc.raw(), m_state, reinterpret_cast<const uint8_t *>(message.constData()), size_t(message.size())) == 0;
}

bool DraftSyncState::inSync(const DraftDoc &doc) { return otso_sync_in_sync(doc.raw(), m_state) == 1; }

namespace DraftDocs {

QJsonObject meta(const Draft &d) {
    QJsonObject m;
    auto add = [&](const char *key, const QString &value) { if (!value.trimmed().isEmpty()) m[key] = value; };
    add("target", d.target);
    QJsonArray tags;
    for (const QString &t : d.tags.split(',')) if (!t.trimmed().isEmpty()) tags << t.trimmed();
    if (!tags.isEmpty()) m["tags"] = tags;
    add("slug", d.slug);
    add("published", d.published);
    add("visibility", d.visibility);
    add("channel", d.channel);
    add("location", d.location);
    if (!d.syndication.isEmpty()) m["syndicate-to"] = QJsonArray::fromStringList(d.syndication);
    if (d.remoteDraft) m["post-status"] = "draft";
    if (d.isHTML) m["html"] = true;
    QJsonObject fields;
    for (auto it = d.fields.begin(); it != d.fields.end(); ++it) if (!it.value().isEmpty()) fields[it.key()] = it.value();
    if (!fields.isEmpty()) m["fields"] = fields;
    if (!d.legs.isEmpty()) {
        QJsonArray legs;
        for (const Leg &l : d.legs) {
            QJsonObject o;
            const QList<std::pair<const char *, QString>> pairs{{"transit-type", l.transitType}, {"operator", l.operatorName}, {"number", l.number},
                {"origin", l.origin}, {"destination", l.destination}, {"departure", l.departure}, {"arrival", l.arrival}};
            for (const auto &[k, v] : pairs) if (!v.isEmpty()) o[k] = v;
            legs << o;
        }
        m["legs"] = legs;
    }
    if (!d.attachments.isEmpty()) {
        const QStringList files = DraftExport::paths(d, {}).attachments;
        QJsonArray list;
        for (int i = 0; i < d.attachments.size(); ++i) {
            const Attachment &a = d.attachments[i];
            QJsonObject o{{"file", files[i]}, {"type", a.mimeType}};
            if (!a.alt.isEmpty()) o["alt"] = a.alt;
            if (a.remoteUrl.isValid() && !a.remoteUrl.isEmpty()) o["url"] = a.remoteUrl.toString();
            list << o;
        }
        m["attachments"] = list;
    }
    // Custom text for Bluesky and Mastodon. Always written, as {} when there is none, so clearing it reaches
    // the other devices; only a client that doesn't know it leaves the key out.
    m["social-copy"] = QJsonObject();
    if (d.socialCopy) {
        QJsonObject targets;
        for (auto it = d.socialCopy->targets.begin(); it != d.socialCopy->targets.end(); ++it) targets[it.key()] = QJsonArray::fromStringList(it.value());
        m["social-copy"] = QJsonObject{{"shared", QJsonArray::fromStringList(d.socialCopy->shared)}, {"targets", targets},
                                       {"separate", d.socialCopy->separate}, {"link-back", d.socialCopy->linkBack}};
    }
    if (d.editUrl.isValid() && !d.editUrl.isEmpty()) add("edits", d.editUrl.toString());
    if (d.accountUrl.isValid() && !d.accountUrl.isEmpty()) add("site", d.accountUrl.toString());
    return m;
}

QJsonObject json(const Draft &d) {
    QJsonObject o{{"id", d.id}, {"type", Kind::key(d.kind)}, {"title", d.title}, {"body", d.content}, {"meta", meta(d)}};
    if (d.position) o["position"] = *d.position;
    return o;
}

bool same(const Draft &a, const Draft &b) { return json(a) == json(b); }

QJsonObject fingerprint(const Draft &d) {
    QJsonObject o = json(d);
    o.remove("id");
    o.remove("position");
    return o;
}

}
