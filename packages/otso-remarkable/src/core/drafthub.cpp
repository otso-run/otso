#include "drafthub.h"
#include <QDateTime>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>

// ---------------------------------------------------------------------------------------------
// The hub's HTTP API

DraftHubClient::DraftHubClient(Http *http, const QString &url, std::function<QString()> token)
    : m_http(http), m_base(normalize(url)), m_token(std::move(token)) {}

QString DraftHubClient::normalize(const QString &url) {
    QString value = url.trimmed();
    while (value.endsWith('/')) value.chop(1);
    if (!value.isEmpty() && !value.contains("://")) value = "https://" + value;
    for (const char *suffix : {"/v1/drafts", "/v1"}) if (value.endsWith(suffix)) value.chop(int(strlen(suffix)));
    while (value.endsWith('/')) value.chop(1);
    return value;
}

static QString wsBase(const QString &base) {
    if (base.startsWith("https://")) return "wss://" + base.mid(8);
    if (base.startsWith("http://")) return "ws://" + base.mid(7);
    return base;
}

QUrl DraftHubClient::socketUrl(const QString &id) const { return QUrl(wsBase(m_base) + "/v1/drafts/" + id + "/sync"); }
QUrl DraftHubClient::eventsUrl() const { return QUrl(wsBase(m_base) + "/v1/drafts/events"); }

QByteArray DraftHubClient::authorization() const {
    const QString token = m_token ? m_token() : QString();
    return token.isEmpty() ? QByteArray() : "Bearer " + token.toUtf8();
}

void DraftHubClient::send(const QByteArray &verb, const QString &path, const QByteArray &body, const QByteArray &accept, bool allow404,
                          std::function<void(const Response &, std::optional<HubProblem>)> done) {
    const QByteArray auth = authorization();
    if (auth.isEmpty()) { done({}, HubProblem{QStringLiteral("Sign in to your site to use the drafts hub."), true}); return; }
    QNetworkRequest request(QUrl(m_base + path));
    request.setRawHeader("Authorization", auth);
    request.setRawHeader("Accept", accept);
    if (!body.isEmpty()) request.setHeader(QNetworkRequest::ContentTypeHeader, "application/octet-stream");
    m_http->send(request, verb, body, [done, allow404](const Response &r) {
        if (r.status == 0) { done(r, HubProblem{QStringLiteral("Couldn’t reach the drafts hub."), false}); return; }
        if (r.status == 401 || r.status == 403) { done(r, HubProblem{QStringLiteral("The drafts hub didn’t accept your sign-in. Sign in to your site again."), true}); return; }
        if (r.status == 404 && allow404) { done(r, std::nullopt); return; }
        if (r.status < 200 || r.status > 299) { done(r, HubProblem{QStringLiteral("The drafts hub answered %1.").arg(r.status), false}); return; }
        done(r, std::nullopt);
    });
}

void DraftHubClient::list(std::function<void(QList<Summary>, std::optional<HubProblem>)> done) {
    send("GET", "/v1/drafts", {}, "application/json", false, [done](const Response &r, std::optional<HubProblem> problem) {
        if (problem) { done({}, problem); return; }
        QList<Summary> out;
        for (const QJsonValue &v : QJsonDocument::fromJson(r.body).object()["drafts"].toArray()) {
            const QJsonObject o = v.toObject();
            Summary s;
            s.id = o["id"].toString().toUpper();
            s.title = o["title"].toString();
            s.modified = qint64(o["modified"].toDouble());
            s.deleted = o["deleted"].toBool();
            for (const QJsonValue &h : o["heads"].toArray()) s.heads << h.toString();
            if (!s.id.isEmpty()) out << s;
        }
        done(out, std::nullopt);
    });
}

void DraftHubClient::document(const QString &id, std::function<void(QByteArray, std::optional<HubProblem>)> done) {
    send("GET", "/v1/drafts/" + id, {}, "application/octet-stream", true, [done](const Response &r, std::optional<HubProblem> problem) {
        done(problem || r.status == 404 ? QByteArray() : r.body, problem);
    });
}

void DraftHubClient::merge(const QString &id, const QByteArray &document, std::function<void(QByteArray, std::optional<HubProblem>)> done) {
    send("POST", "/v1/drafts/" + id, document, "application/octet-stream", false, [done](const Response &r, std::optional<HubProblem> problem) {
        done(problem ? QByteArray() : r.body, problem);
    });
}

void DraftHubClient::remove(const QString &id, std::function<void(std::optional<HubProblem>)> done) {
    send("DELETE", "/v1/drafts/" + id, {}, "*/*", true, [done](const Response &, std::optional<HubProblem> problem) { done(problem); });
}

// ---------------------------------------------------------------------------------------------
// The documents on the tablet

DraftDocStore::DraftDocStore(const QString &folder) : m_dir(folder) { m_dir.mkpath("."); }

QString DraftDocStore::path(const QString &id, const QString &ext) const { return m_dir.filePath(id.toUpper() + ext); }

static QByteArray readFile(const QString &path) {
    QFile f(path);
    return f.open(QIODevice::ReadOnly) ? f.readAll() : QByteArray();
}

static void writeFile(const QString &path, const QByteArray &data) {
    QSaveFile f(path);
    if (f.open(QIODevice::WriteOnly)) { f.write(data); f.commit(); }
}

QByteArray DraftDocStore::load(const QString &id) const { return readFile(path(id, ".automerge")); }
void DraftDocStore::save(const QString &id, const QByteArray &doc) const { writeFile(path(id, ".automerge"), doc); }
QByteArray DraftDocStore::base(const QString &id) const { return readFile(path(id, ".base")); }
void DraftDocStore::setBase(const QString &id, const QByteArray &doc) const { writeFile(path(id, ".base"), doc); }

std::optional<QSet<QString>> DraftDocStore::synced(const QString &id) const {
    if (!QFile::exists(path(id, ".synced"))) return std::nullopt;
    QSet<QString> out;
    for (const QJsonValue &v : QJsonDocument::fromJson(readFile(path(id, ".synced"))).array()) out << v.toString();
    return out;
}

void DraftDocStore::setSynced(const QString &id, const QSet<QString> &heads) const {
    QStringList list(heads.begin(), heads.end());
    list.sort();
    writeFile(path(id, ".synced"), QJsonDocument(QJsonArray::fromStringList(list)).toJson(QJsonDocument::Compact));
}

QStringList DraftDocStore::pendingDeletes() const {
    QStringList out;
    for (const QString &name : m_dir.entryList({"*.deleted"}, QDir::Files)) out << name.chopped(8);
    return out;
}

void DraftDocStore::setPendingDelete(const QString &id, bool pending) const {
    if (pending) writeFile(path(id, ".deleted"), "1");
    else QFile::remove(path(id, ".deleted"));
}

void DraftDocStore::remove(const QString &id) const {
    for (const char *ext : {".automerge", ".base", ".synced"}) QFile::remove(path(id, ext));
}

// ---------------------------------------------------------------------------------------------
// Sync rounds

static QSet<QString> headSet(const DraftDoc &doc) {
    const QStringList h = doc.heads();
    return QSet<QString>(h.begin(), h.end());
}

DraftDoc &DraftHubSync::document(const QString &id) {
    const QString key = id.toUpper();
    auto it = m_docs.find(key);
    if (it != m_docs.end()) return *it->second;
    std::optional<DraftDoc> loaded = DraftDoc::load(m_store->load(key));
    auto doc = std::make_unique<DraftDoc>(loaded ? std::move(*loaded) : DraftDoc());
    return *m_docs.emplace(key, std::move(doc)).first->second;
}

std::optional<Draft> DraftHubSync::open(const Draft &draft, qint64 now) {
    touch(draft.id);
    DraftDoc &doc = document(draft.id);
    absorb(draft.id, doc, draft, now);
    std::optional<Draft> next = doc.read(draft.id, &draft);
    if (next && !DraftDocs::same(*next, draft)) return next;
    return std::nullopt;
}

void DraftHubSync::keep(const QString &id, bool inSync, const QByteArray &base) {
    touch(id);
    DraftDoc &doc = document(id);
    m_store->save(id, doc.save());
    m_store->setBase(id, base);
    if (inSync) m_store->setSynced(id, headSet(doc));
}

void DraftHubSync::deleted(const QString &id) { touch(id); m_store->setPendingDelete(id.toUpper(), true); }

// Writes the tablet's copy into the document as edits against the base, so a copy that is behind never
// undoes what other devices wrote. Returns true when it changed anything.
bool DraftHubSync::absorb(const QString &id, DraftDoc &doc, const Draft &draft, qint64 now) {
    std::optional<DraftDoc> base = DraftDoc::load(m_store->base(id));
    if (!base) {
        // The first time, the copy here is all there is to go by; from now on it matches the document.
        const bool wrote = doc.write(draft, now);
        const QByteArray bytes = doc.save();
        m_store->save(id, bytes);
        m_store->setBase(id, bytes);
        return wrote;
    }
    if (!base->write(draft, now)) return false;
    // The document is saved first, so the base never holds edits the saved document lacks.
    doc.merge(*base);
    m_store->save(id, doc.save());
    m_store->setBase(id, base->save());
    return true;
}

void DraftHubSync::keepDocument(const QString &id, DraftDoc &doc, const QSet<QString> &acked) {
    m_store->save(id, doc.save());
    m_store->setSynced(id, acked);
}

void DraftHubSync::forget(const QString &id) {
    m_store->remove(id);
    m_docs.erase(id.toUpper());
}

struct DraftHubSync::Round {
    QMap<QString, Draft> local;
    QStringList localIds, pending, remoteIds;
    QString open;
    Apply apply;
    std::function<void(Result)> done;
    Result result;
    QMap<QString, DraftHubClient::Summary> remote;
    int phase = 0, index = 0;
    qint64 now = 0;
    quint64 started = 0;
};

void DraftHubSync::sync(const QList<Draft> &drafts, const QString &open, Apply apply, std::function<void(Result)> done) {
    auto round = std::make_shared<Round>();
    for (const Draft &d : drafts) { round->local[d.id.toUpper()] = d; round->localIds << d.id.toUpper(); }
    round->open = open.toUpper();
    round->apply = std::move(apply);
    round->done = std::move(done);
    round->pending = m_store->pendingDeletes();
    round->now = QDateTime::currentMSecsSinceEpoch();
    round->started = m_clock;
    step(round);
}

void DraftHubSync::step(std::shared_ptr<Round> round) {
    if (m_cancelled) { round->done(round->result); return; }
    auto fail = [round](const HubProblem &problem) { round->result.problem = problem; round->done(round->result); };
    auto next = [this, round]() { round->index++; step(round); };

    // Deletions made here.
    if (round->phase == 0) {
        if (round->index >= round->pending.size()) { round->phase = 1; round->index = 0; step(round); return; }
        const QString id = round->pending[round->index];
        if (round->local.contains(id)) { m_store->setPendingDelete(id, false); next(); return; }
        // Still open, as when every word was cleared: the composer may fill it again, so it waits.
        if (id == round->open) { next(); return; }
        m_hub->remove(id, [this, round, id, fail, next](std::optional<HubProblem> problem) {
            if (m_cancelled) { round->done(round->result); return; }
            if (problem) { fail(*problem); return; }
            m_store->setPendingDelete(id, false);
            forget(id);
            next();
        });
        return;
    }
    // What the hub has.
    if (round->phase == 1) {
        m_hub->list([this, round, fail](QList<DraftHubClient::Summary> list, std::optional<HubProblem> problem) {
            if (problem) { fail(*problem); return; }
            for (const auto &s : list) { round->remote[s.id] = s; round->remoteIds << s.id; }
            round->phase = 2;
            round->index = 0;
            step(round);
        });
        return;
    }
    // Each draft on the tablet.
    if (round->phase == 2) {
        if (round->index >= round->localIds.size()) { round->phase = 3; round->index = 0; step(round); return; }
        const QString id = round->localIds[round->index];
        // Open in the composer, or opened, saved or deleted since the round began: the round's copy is stale.
        if (id == round->open || touchedSince(id, round->started)) { next(); return; }
        const Draft draft = round->local[id];
        DraftDoc &doc = document(id);
        const QSet<QString> before = headSet(doc);
        const bool wrote = absorb(id, doc, draft, round->now);
        const bool unpushed = wrote || m_store->synced(id) != before;
        const auto there = round->remote.find(id);
        if (there != round->remote.end() && there->deleted && !unpushed) {
            // Deleted on another device, and not changed here since: delete it here too.
            if (round->apply(Change{true, id, {}, draft})) { round->result.removed << id; forget(id); }
            next();
            return;
        }
        if (there != round->remote.end() && there->heads == headSet(doc)) { finishLocal(round, id, draft, there->heads); return; }
        m_hub->merge(id, doc.save(), [this, round, id, draft, unpushed, fail, next](QByteArray reply, std::optional<HubProblem> problem) {
            if (m_cancelled) { round->done(round->result); return; }
            if (problem) { fail(*problem); return; }
            DraftDoc &doc = document(id);
            // What the hub answered with is what it has; edits made here meanwhile (the composer) aren't in it.
            QSet<QString> acked = m_store->synced(id).value_or(QSet<QString>());
            if (std::optional<DraftDoc> theirs = DraftDoc::load(reply)) { acked = headSet(*theirs); doc.merge(*theirs); }
            if (!doc.isDeleted()) { finishLocal(round, id, draft, acked); return; }
            if (!unpushed) {
                keepDocument(id, doc, acked);
                if (round->apply(Change{true, id, {}, draft})) { round->result.removed << id; forget(id); }
                next();
                return;
            }
            // Changed here after another device deleted it: keep it, everywhere, with both sides' edits.
            doc.revive(round->now);
            m_hub->merge(id, doc.save(), [this, round, id, draft, fail](QByteArray reply, std::optional<HubProblem> problem) {
                if (m_cancelled) { round->done(round->result); return; }
                if (problem) { fail(*problem); return; }
                DraftDoc &doc = document(id);
                QSet<QString> acked = m_store->synced(id).value_or(QSet<QString>());
                if (std::optional<DraftDoc> theirs = DraftDoc::load(reply)) { acked = headSet(*theirs); doc.merge(*theirs); }
                finishLocal(round, id, draft, acked);
            });
        });
        return;
    }
    // Drafts only the hub has: new from other devices.
    if (round->phase == 3) {
        while (round->index < round->remoteIds.size()) {
            const QString id = round->remoteIds[round->index];
            const auto &s = round->remote[id];
            if (round->local.contains(id) || id == round->open || touchedSince(id, round->started) || round->pending.contains(id) || s.deleted) { round->index++; continue; }
            m_hub->document(id, [this, round, id, fail, next](QByteArray bytes, std::optional<HubProblem> problem) {
                if (m_cancelled) { round->done(round->result); return; }
                if (problem) { fail(*problem); return; }
                std::optional<DraftDoc> fetched = DraftDoc::load(bytes);
                if (!fetched || fetched->isDeleted()) { next(); return; }
                // A composer opened since the round began may already share this document: merge into it.
                DraftDoc &doc = document(id);
                doc.merge(*fetched);
                std::optional<Draft> draft = doc.isDeleted() ? std::nullopt : doc.read(id);
                if (!draft) { next(); return; }
                keepDocument(id, doc, headSet(*fetched));
                if (round->apply(Change{false, id, *draft, std::nullopt})) { round->result.saved << *draft; m_store->setBase(id, doc.save()); }
                next();
            });
            return;
        }
        round->done(round->result);
    }
}

void DraftHubSync::finishLocal(std::shared_ptr<Round> round, const QString &id, const Draft &draft, const QSet<QString> &acked) {
    DraftDoc &doc = document(id);
    keepDocument(id, doc, acked);
    std::optional<Draft> next = doc.read(id, &draft);
    if (next) {
        const bool same = DraftDocs::same(*next, draft);
        if (same || round->apply(Change{false, id, *next, draft})) {
            if (!same) round->result.saved << *next;
            m_store->setBase(id, doc.save());
        }
    }
    round->index++;
    step(round);
}

// ---------------------------------------------------------------------------------------------
// Live editing

LiveDraft::LiveDraft(const QString &id, DraftDoc &doc, std::function<void(const QByteArray &)> send)
    : m_id(id), m_doc(doc), m_seen(doc.fork()), m_send(std::move(send)) {}

void LiveDraft::connected() {
    m_state.reset();
    flush();
}

std::optional<Draft> LiveDraft::edit(const Draft &draft, qint64 now) {
    if (m_seen.write(draft, now)) {
        m_doc.merge(m_seen);
        flush();
    }
    return catchUp(draft);
}

std::optional<Draft> LiveDraft::receive(const QByteArray &message, const Draft &local) {
    m_state.receive(m_doc, message);
    flush();
    return catchUp(local);
}

QByteArray LiveDraft::snapshot(const Draft &draft, qint64 now) {
    if (m_seen.write(draft, now)) {
        m_doc.merge(m_seen);
        flush();
    }
    return m_seen.save();
}

bool LiveDraft::inSync() { return m_state.inSync(m_doc); }

std::optional<Draft> LiveDraft::catchUp(const Draft &local) {
    if (headSet(m_doc) == headSet(m_seen)) return std::nullopt;
    m_seen.merge(m_doc);
    return m_doc.read(m_id, &local);
}

void LiveDraft::flush() {
    for (int i = 0; i < 100; ++i) {
        const QByteArray message = m_state.generate(m_doc);
        if (message.isEmpty()) return;
        if (m_send) m_send(message);
    }
}
