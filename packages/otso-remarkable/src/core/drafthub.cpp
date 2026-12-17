#include "drafthub.h"
#include "draftsync.h"
#include <algorithm>
#include <tuple>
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
    m_settled.remove(id.toUpper());
    m_store->remove(id);
    m_docs.erase(id.toUpper());
}

struct DraftHubSync::Round {
    QMap<QString, Draft> local;
    QSet<QString> handled;                  // settled this round by matching copies
    QMap<QString, Draft> latest;            // each draft as the tablet now has it
    QList<QPair<QString, QString>> adopt;   // tablet's copy -> the hub's draft it is a copy of
    struct CopyStep { QString keeper, other; bool write = false; QStringList group; };
    QList<CopyStep> copies;                 // write the newest copy into the one that stays, then remove the others
    QSet<QString> blocked;                  // copies that stay whose newest version the tablet couldn't take yet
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

static bool hasMediaOnlyHere(const Draft &draft) {
    for (const Attachment &a : draft.attachments) if (!a.path.isEmpty() && a.remoteUrl.isEmpty()) return true;
    return false;
}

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
            for (const auto &s : list) { round->remote[s.id.toUpper()] = s; round->remoteIds << s.id.toUpper(); }
            pairCopies(round);
            keepMediaOfMergedCopies(round);
            round->phase = 10;
            round->index = 0;
            step(round);
        });
        return;
    }
    // Copies of drafts the hub already has under another id.
    if (round->phase == 10) {
        if (round->index >= round->adopt.size()) { round->phase = 2; round->index = 0; step(round); return; }
        adopt(round);
        return;
    }
    // Each draft on the tablet.
    if (round->phase == 2) {
        if (round->index >= round->localIds.size()) { round->phase = 3; round->index = 0; step(round); return; }
        const QString id = round->localIds[round->index];
        // Open in the composer, or opened, saved or deleted since the round began: the round's copy is stale.
        if (id == round->open || round->handled.contains(id) || touchedSince(id, round->started)) { next(); return; }
        const Draft draft = round->local[id];
        DraftDoc &doc = document(id);
        const auto settled = m_settled.find(id);
        const auto listed = round->remote.find(id);
        if (settled != m_settled.end() && DraftDocs::same(*settled, draft) && listed != round->remote.end() && !listed->deleted
            && listed->heads == headSet(doc)) {
            round->latest[id] = draft;
            next();
            return;
        }
        m_settled.remove(id);
        const QSet<QString> before = headSet(doc);
        const bool wrote = absorb(id, doc, draft, round->now);
        const bool unpushed = wrote || m_store->synced(id) != before;
        const auto there = round->remote.find(id);
        if (there != round->remote.end() && there->deleted && !unpushed) {
            // Made one with a copy that stays: it waits until that copy here lists every drawing or recording only the
            // tablet has, which keepMediaOfMergedCopies does once the copy has arrived, isn't open and saves.
            if (hasMediaOnlyHere(draft)) {
                bool copyStays = false;
                for (const auto &s : round->remote)
                    if (!s.deleted && s.id.toUpper() != id && keyOf(s.id.toUpper()) == keyOf(id)) copyStays = true;
                if (copyStays)
                    for (const Attachment &mine : draft.attachments) {
                        if (mine.path.isEmpty() || !mine.remoteUrl.isEmpty()) continue;
                        bool kept = false;
                        // As this round accepted the copy that stays (after the hub's version of it came in, which
                        // may have dropped a drawing): one not settled yet this round doesn't count.
                        for (auto other = round->latest.cbegin(); other != round->latest.cend(); ++other) {
                            const auto s = round->remote.find(other.key());
                            if (other.key() == id || keyOf(other.key()) != keyOf(id) || s == round->remote.end() || s->deleted) continue;
                            for (const Attachment &a : other->attachments) if (a.path == mine.path) kept = true;
                        }
                        if (!kept) { next(); return; }
                    }
            }
            // Deleted on another device, and not changed here since: delete it here too. Files the copy that stays
            // took over (above) are kept.
            Change c{true, id, {}, draft};
            // The copy that stays (every device picks the same one) takes over this one's file in the GitHub folder.
            for (const auto &s : round->remote) {
                const QString other = s.id.toUpper();
                if (!s.deleted && other != id && keyOf(other) == keyOf(id) && (c.into.isEmpty() || other < c.into)) c.into = other;
            }
            for (const QString &other : round->localIds)
                if (other != id && keyOf(other) == keyOf(id))
                    for (const Attachment &a : round->local[other].attachments)
                        for (const Attachment &mine : draft.attachments)
                            if (!mine.path.isEmpty() && a.path == mine.path) c.keepMedia = true;
            for (auto other = round->latest.cbegin(); other != round->latest.cend(); ++other)
                if (other.key() != id && keyOf(other.key()) == keyOf(id))
                    for (const Attachment &a : other->attachments)
                        for (const Attachment &mine : draft.attachments)
                            if (!mine.path.isEmpty() && a.path == mine.path) c.keepMedia = true;
            if (round->apply(c)) { round->result.removed << id; forget(id); }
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
            if (round->local.contains(id) || round->handled.contains(id) || id == round->open || touchedSince(id, round->started) || round->pending.contains(id) || s.deleted) { round->index++; continue; }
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
                if (round->apply(Change{false, id, *draft, std::nullopt})) {
                    round->result.saved << *draft;
                    m_store->setBase(id, doc.save());
                    round->latest[id] = *draft;
                }
                next();
            });
            return;
        }
        groupCopies(round);
        round->phase = 4;
        round->index = 0;
        step(round);
        return;
    }
    // Copies of one draft that reached the hub under different ids become one.
    if (round->phase == 4) {
        if (round->index >= round->copies.size()) { round->done(round->result); return; }
        mergeCopy(round);
    }
}

// Another device may have made copies of one draft into one and deleted the others. A drawing or recording only the
// tablet has, in a copy that went, joins the copy that stays here before that copy is removed: it was never on the
// hub, so the other device couldn't keep it. The next round sends it to the hub.
void DraftHubSync::keepMediaOfMergedCopies(std::shared_ptr<Round> round) {
    QStringList ids = round->localIds;
    ids.sort();
    for (const QString &id : ids) {
        const auto there = round->remote.find(id);
        if (id == round->open || there == round->remote.end() || !there->deleted || !hasMediaOnlyHere(round->local[id])) continue;
        QString keeper;
        for (const QString &other : ids) {
            const auto s = round->remote.find(other);
            if (other != id && other != round->open && keyOf(other) == keyOf(id) && s != round->remote.end() && !s->deleted
                && (keeper.isEmpty() || other < keeper)) keeper = other;
        }
        if (keeper.isEmpty()) continue;
        const Draft before = round->local[keeper];
        Draft with = before;
        QSet<QString> have;
        for (const Attachment &a : with.attachments) have << a.id.left(8).toLower();
        bool changed = false;
        for (const Attachment &a : round->local[id].attachments) {
            if (a.path.isEmpty() || !a.remoteUrl.isEmpty()) continue;
            const QString key = a.id.left(8).toLower();
            if (!have.contains(key)) { have << key; with.attachments << a; changed = true; continue; }
            // One the copy that stays lists without its file gets this one's.
            for (Attachment &mine : with.attachments)
                if (mine.path.isEmpty() && mine.id.left(8).toLower() == key) { mine.path = a.path; changed = true; }
        }
        if (!changed || !round->apply(Change{false, keeper, with, before})) continue;
        for (int i = round->result.saved.size() - 1; i >= 0; --i) if (round->result.saved[i].id == keeper) round->result.saved.removeAt(i);
        round->result.saved << with;
        round->local[keeper] = with;
        m_settled.remove(keeper);
    }
}

// Pairs each draft the hub has never seen from this tablet with the hub's draft it is a copy of: one another device
// imported from the same file in a GitHub folder, whose id starts with the 8 characters that end the file's name.
void DraftHubSync::pairCopies(std::shared_ptr<Round> round) {
    QMap<QString, QList<DraftHubClient::Summary>> candidates;
    for (const auto &s : round->remote) {
        const QString id = s.id.toUpper();
        if (s.deleted || round->local.contains(id) || round->pending.contains(id) || id == round->open) continue;
        candidates[shortId(id)] << s;
    }
    QStringList ids = round->localIds;
    ids.sort();
    for (const QString &id : ids) {
        // A draft whose id the hub has only as this tablet's earlier version kept as history (a round that stopped
        // after sending it) is still a copy to adopt.
        const auto there = round->remote.find(id);
        if (id == round->open || (there != round->remote.end() && !there->deleted) || m_store->synced(id) || touchedSince(id, round->started)) continue;
        QList<DraftHubClient::Summary> &options = candidates[keyOf(id)];
        if (options.isEmpty()) continue;
        // Two copies with the same short id: the one with the same title first.
        const QString title = round->local[id].title;
        std::sort(options.begin(), options.end(), [&](const auto &a, const auto &b) {
            return std::make_pair(a.title == title ? 0 : 1, a.id.toUpper()) < std::make_pair(b.title == title ? 0 : 1, b.id.toUpper());
        });
        round->adopt << qMakePair(id, options.takeFirst().id.toUpper());
    }
}

// The tablet's copy takes the hub's id instead of becoming a second draft. When the two differ, the hub's version
// stays and the tablet's is written into the draft's history first, so neither is lost.
void DraftHubSync::adopt(std::shared_ptr<Round> round) {
    const QString id = round->adopt[round->index].first, target = round->adopt[round->index].second;
    auto next = [this, round]() { round->index++; step(round); };
    auto fail = [round](const HubProblem &problem) { round->result.problem = problem; round->done(round->result); };
    m_hub->document(target, [this, round, id, target, next, fail](QByteArray bytes, std::optional<HubProblem> problem) {
        if (m_cancelled) { round->done(round->result); return; }
        if (problem) { fail(*problem); return; }
        std::optional<DraftDoc> fetched = DraftDoc::load(bytes);
        if (!fetched || touchedSince(id, round->started)) { next(); return; }
        DraftDoc &doc = document(target);
        doc.merge(*fetched);
        if (doc.isDeleted()) { next(); return; }
        Draft mine = round->local[id];
        mine.id = target;
        std::optional<Draft> theirs = doc.read(target, &mine);
        if (!theirs) { next(); return; }
        auto finish = [this, round, id, target, mine, next](const QSet<QString> &acked) {
            DraftDoc &doc = document(target);
            keepDocument(target, doc, acked);
            std::optional<Draft> adopted = doc.read(target, &mine);
            if (!adopted) { next(); return; }
            // A picture or recording only the tablet has, not uploaded anywhere, stays with the draft: its file
            // belongs to the copy the hub's id replaces. The next round sends it to the hub.
            const QStringList have = DraftExport::paths(*adopted, {}).attachments, ours = DraftExport::paths(mine, {}).attachments;
            for (int i = 0; i < mine.attachments.size(); ++i) {
                const Attachment &a = mine.attachments[i];
                if (!have.contains(ours[i]) && !a.path.isEmpty() && a.remoteUrl.isEmpty()) adopted->attachments << a;
            }
            // Either way neither id is sent or imported again this round; a refused change is tried on the next.
            round->handled << id << target;
            Change c{false, id, *adopted, round->local[id]};
            c.replace = true;
            c.into = target;
            if (round->apply(c)) {
                round->result.saved << *adopted;
                round->result.removed << id;
                m_store->setBase(target, doc.save());
                forget(id);
                round->local.remove(id);
                round->local[target] = *adopted;
                round->latest[target] = *adopted;
            }
            next();
        };
        if (DraftDocs::fingerprint(mine) == DraftDocs::fingerprint(*theirs)) { finish(headSet(*fetched)); return; }
        // The tablet's version is kept on the hub under its own id, as a deleted draft whose history stays. The hub's
        // draft itself isn't written to, so two devices adopting at once can't double its words.
        // It is sent already deleted, in one request, so a live second copy of old words can never be left behind.
        const QSet<QString> acked = headSet(*fetched);
        auto send = [this, round, id, acked, finish, fail](DraftDoc archive) {
            // An earlier round that stopped part way may have sent it already: sent again only if changed here since.
            if (std::optional<Draft> sent = archive.read(id); sent && DraftDocs::fingerprint(*sent) == DraftDocs::fingerprint(round->local[id])) { finish(acked); return; }
            archive.write(round->local[id], round->now);
            archive.markDeleted(round->now);
            m_hub->merge(id, archive.save(), [this, round, acked, finish, fail](QByteArray, std::optional<HubProblem> problem) {
                if (m_cancelled) { round->done(round->result); return; }
                if (problem) { fail(*problem); return; }
                finish(acked);
            });
        };
        if (!round->remote.contains(id)) { send(DraftDoc()); return; }
        m_hub->document(id, [this, round, send, fail](QByteArray bytes, std::optional<HubProblem> problem) {
            if (m_cancelled) { round->done(round->result); return; }
            if (problem) { fail(*problem); return; }
            std::optional<DraftDoc> sent = DraftDoc::load(bytes);
            send(sent ? std::move(*sent) : DraftDoc());
        });
    });
}

// Groups the drafts the hub and the tablet both have by the file they came from. In each group the copy that stays
// is the one whose id starts with the file's 8 characters (the id every other device matches), then the one created
// first, then the smaller id, so every device keeps the same one.
void DraftHubSync::groupCopies(std::shared_ptr<Round> round) {
    QMap<QString, QStringList> groups;
    for (auto it = round->latest.begin(); it != round->latest.end(); ++it) {
        const QString id = it.key();
        if (!round->remote.contains(id) || id == round->open || touchedSince(id, round->started) || document(id).isDeleted()) continue;
        groups[keyOf(id)] << id;
    }
    for (auto g = groups.begin(); g != groups.end(); ++g) {
        if (g->size() < 2) continue;
        auto rank = [&](const QString &id) { return std::make_tuple(shortId(id) == g.key() ? 0 : 1, document(id).created(), id); };
        auto version = [&](const QString &id) { return document(id).modified(); };
        QString keeper = g->first();
        for (const QString &id : *g) if (rank(id) < rank(keeper)) keeper = id;
        QStringList others;
        for (const QString &id : *g) if (id != keeper && round->latest[id].kind == round->latest[keeper].kind) others << id;
        others.sort();
        // The most recently changed copy's words win: picked before anything is written, since writing into the copy
        // that stays makes it the newest.
        QString newest;
        for (const QString &id : others)
            if (newest.isEmpty() || std::make_pair(version(id), id) > std::make_pair(version(newest), newest)) newest = id;
        if (!newest.isEmpty() && version(newest) > version(keeper)) round->copies << Round::CopyStep{keeper, newest, true, others};
        for (const QString &other : others) round->copies << Round::CopyStep{keeper, other, false, others};
    }
}

// Writes the newest copy's version into the one that stays, or deletes one copy through the hub, which keeps its
// history. A copy only goes once the one that stays holds the newest version.
void DraftHubSync::mergeCopy(std::shared_ptr<Round> round) {
    const Round::CopyStep step = round->copies[round->index];
    const QString keeper = step.keeper, other = step.other;
    auto next = [this, round]() { round->index++; this->step(round); };
    auto fail = [round](const HubProblem &problem) { round->result.problem = problem; round->done(round->result); };
    if (round->blocked.contains(keeper) || !round->latest.contains(keeper) || !round->latest.contains(other)
        || touchedSince(keeper, round->started) || touchedSince(other, round->started)) { next(); return; }
    const Draft copy = round->latest[other];
    if (!step.write) {
        // The copy that stays deleted on another device since this round listed it: the copies are left for the next
        // round, so the last live one isn't deleted too.
        m_hub->document(keeper, [this, round, keeper, other, copy, next, fail](QByteArray keeperBytes, std::optional<HubProblem> keeperProblem) {
        if (m_cancelled) { round->done(round->result); return; }
        if (keeperProblem) { fail(*keeperProblem); return; }
        if (std::optional<DraftDoc> keeperOnHub = DraftDoc::load(keeperBytes); !keeperOnHub || keeperOnHub->isDeleted()) {
            round->blocked << keeper;
            next();
            return;
        }
        // A copy changed on another device since this round read it is left for the next round, which reads the
        // change first: its words aren't deleted unseen.
        m_hub->document(other, [this, round, keeper, other, copy, next, fail](QByteArray bytes, std::optional<HubProblem> problem) {
            if (m_cancelled) { round->done(round->result); return; }
            if (problem) { fail(*problem); return; }
            if (std::optional<DraftDoc> onHub = DraftDoc::load(bytes); onHub && onHub->heads() != document(other).heads()) { next(); return; }
            // A picture or recording only this copy has here, not uploaded anywhere, joins the copy that stays first
            // (its file is kept); the next round sends it to the hub.
            const Draft kept = round->latest[keeper];
            QSet<QString> have;
            for (const Attachment &a : kept.attachments) have << a.id.left(8).toLower();
            Draft with = kept;
            bool changed = false;
            // One the draft lists without a file here gets this copy's file.
            for (Attachment &mine : with.attachments)
                if (mine.path.isEmpty())
                    for (const Attachment &a : copy.attachments)
                        if (!a.path.isEmpty() && a.id.left(8).toLower() == mine.id.left(8).toLower()) { mine.path = a.path; changed = true; break; }
            for (const Attachment &a : copy.attachments)
                if (!have.contains(a.id.left(8).toLower()) && !a.path.isEmpty() && a.remoteUrl.isEmpty()) { have << a.id.left(8).toLower(); with.attachments << a; changed = true; }
            if (changed) {
                if (!round->apply(Change{false, keeper, with, kept})) { next(); return; }
                for (int i = round->result.saved.size() - 1; i >= 0; --i) if (round->result.saved[i].id == keeper) round->result.saved.removeAt(i);
                round->result.saved << with;
                round->latest[keeper] = with;
            }
            Change c{true, other, {}, copy};
            c.keepMedia = true;
            c.into = keeper;
            if (!round->apply(c)) { next(); return; }
            round->result.removed << other;
            m_store->setPendingDelete(other, true);
            m_hub->remove(other, [this, round, other, next, fail](std::optional<HubProblem> problem) {
                if (m_cancelled) { round->done(round->result); return; }
                if (problem) { fail(*problem); return; }
                m_store->setPendingDelete(other, false);
                forget(other);
                next();
            });
        });
        });
        return;
    }
    const Draft kept = round->latest[keeper];
    Draft asKept = copy;
    asKept.id = keeper;
    asKept.original = kept.original;
    if (DraftDocs::fingerprint(asKept) == DraftDocs::fingerprint(kept)) { next(); return; }
    const qint64 version = document(other).modified();
    // Pictures not uploaded yet live only in the tablet's copies: the one that stays keeps their files.
    Draft local = kept;
    QSet<QString> ids;
    for (const Attachment &a : kept.attachments) ids << a.id;
    for (const QString &id : step.group)
        for (const Attachment &a : round->latest[id].attachments) if (!ids.contains(a.id)) { ids << a.id; local.attachments << a; }
    // Another device may be making these copies one right now: with the hub's latest copy that stays, its change
    // time shows when the newest words are already in it, so they aren't written in twice.
    // Its document may move on below while the tablet refuses the change (it is open, say): the next round then reads
    // it again rather than trusting what the tablet last had.
    m_settled.remove(keeper);
    m_hub->document(keeper, [this, round, keeper, kept, local, asKept, version, next, fail](QByteArray bytes, std::optional<HubProblem> problem) {
        if (m_cancelled) { round->done(round->result); return; }
        if (problem) { fail(*problem); return; }
        DraftDoc &keeperDoc = document(keeper);
        std::optional<DraftDoc> fresh = DraftDoc::load(bytes);
        bool moved = false;
        if (fresh) {
            const QStringList before = keeperDoc.heads();
            keeperDoc.merge(*fresh);
            moved = keeperDoc.heads() != before;
            if (moved && !keeperDoc.isDeleted()) {
                // The hub's copy moved on since this round read it: the tablet takes it before going further.
                std::optional<Draft> refreshed = keeperDoc.read(keeper, &kept);
                if (!refreshed || !round->apply(Change{false, keeper, *refreshed, kept})) { round->blocked << keeper; next(); return; }
                keepDocument(keeper, keeperDoc, headSet(*fresh));
                m_store->setBase(keeper, keeperDoc.save());
                m_settled.remove(keeper.toUpper());
                m_settled.remove(keeper);
                for (int i = round->result.saved.size() - 1; i >= 0; --i) if (round->result.saved[i].id == keeper) round->result.saved.removeAt(i);
                round->result.saved << *refreshed;
                round->latest[keeper] = *refreshed;
            }
        }
        // Deleted on another device meanwhile: the copies are left for the next round, so none goes unseen.
        if (keeperDoc.isDeleted()) { round->blocked << keeper; next(); return; }
        // Otherwise the copy that stays changed on another device after this round picked the newest words: the
        // copies are left for the next round, which compares their times again, so that change isn't written over.
        if (moved) {
            std::optional<Draft> now = keeperDoc.read(keeper);
            if (!now || DraftDocs::fingerprint(*now) != DraftDocs::fingerprint(asKept)) round->blocked << keeper;
            next();
            return;
        }
        const Draft keptNow = round->latest[keeper];
        // Written with the newest copy's own change time, so a copy edited elsewhere meanwhile still ranks above it.
        keeperDoc.write(asKept, version);
        m_hub->merge(keeper, keeperDoc.save(), [this, round, keeper, kept = keptNow, local, next, fail](QByteArray reply, std::optional<HubProblem> problem) {
            if (m_cancelled) { round->done(round->result); return; }
            if (problem) { fail(*problem); return; }
            DraftDoc &doc = document(keeper);
            QSet<QString> acked = m_store->synced(keeper).value_or(QSet<QString>());
            if (std::optional<DraftDoc> theirs = DraftDoc::load(reply)) { acked = headSet(*theirs); doc.merge(*theirs); }
            keepDocument(keeper, doc, acked);
            std::optional<Draft> merged = doc.read(keeper, &local);
            // A drawing or recording only the tablet has, which the newer words don't list, stays with the draft.
            if (merged) {
                QSet<QString> have;
                for (const Attachment &a : merged->attachments) have << a.id.left(8).toLower();
                for (const Attachment &a : local.attachments)
                    if (!have.contains(a.id.left(8).toLower()) && !a.path.isEmpty() && a.remoteUrl.isEmpty()) { have << a.id.left(8).toLower(); merged->attachments << a; }
            }
            if (!merged || !round->apply(Change{false, keeper, *merged, kept})) { round->blocked << keeper; next(); return; }
            round->result.saved << *merged;
            m_store->setBase(keeper, doc.save());
            round->latest[keeper] = *merged;
            next();
        });
    });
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
            round->latest[id] = *next;
            m_settled[id] = *next;
        }
        // A draft whose save was refused is left out of finding copies until the tablet has what the hub has.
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
    m_shared.reset();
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

// Presence frames count code points; the composer counts UTF-16 units.
static int codePoints(const QString &text, int units) {
    int points = 0;
    for (int i = 0; i < qMin(units, int(text.size())); ++i)
        if (!text.at(i).isLowSurrogate()) points++;
    return points;
}

static int utf16Units(const QString &text, int points) {
    int i = 0;
    for (; i < text.size() && points > 0; ++i) {
        if (text.at(i).isHighSurrogate() && i + 1 < text.size() && text.at(i + 1).isLowSurrogate()) ++i;
        points--;
    }
    return i;
}

QByteArray LiveDraft::presence(const QString &name, int caret, bool again) {
    if (m_seen.isEmpty()) return {};
    const std::optional<Draft> shown = m_seen.read(m_id);
    const QString body = shown ? shown->content : QString();
    const int index = codePoints(body, qBound(0, caret, int(body.size())));
    const QString cursor = m_seen.cursor(index);
    const std::pair<QString, int> at{cursor, index};
    if (!again && m_shared == at) return {};
    m_shared = at;
    QJsonObject frame{{"type", "presence"}, {"name", name.left(60)}, {"index", index}};
    if (!cursor.isEmpty()) frame["cursor"] = cursor;
    return QJsonDocument(frame).toJson(QJsonDocument::Compact);
}

bool LiveDraft::heard(const QString &text) {
    if (text.size() > 1024) return false;
    const QJsonObject o = QJsonDocument::fromJson(text.toUtf8()).object();
    const QString peer = o["peer"].toString();
    if (o["type"].toString() != "presence" || peer.isEmpty()) return false;
    if (o["gone"].toBool()) return m_presences.remove(peer) > 0;
    Presence p;
    p.name = o["name"].toString().left(60);
    if (p.name.isEmpty()) p.name = QStringLiteral("Another device");
    p.cursor = o["cursor"].toString();
    p.index = o["index"].isDouble() ? o["index"].toInt(-1) : -1;
    m_presences[peer] = p;
    return true;
}

QList<OtherCursor> LiveDraft::others() const {
    QList<OtherCursor> out;
    if (m_presences.isEmpty()) return out;
    const std::optional<Draft> shown = m_seen.read(m_id);
    const QString body = shown ? shown->content : QString();
    for (auto it = m_presences.cbegin(); it != m_presences.cend(); ++it) {
        const int at = m_seen.cursorIndex(it->cursor, it->index);
        if (at >= 0) out << OtherCursor{it.key(), it->name, utf16Units(body, at)};
    }
    return out;
}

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
