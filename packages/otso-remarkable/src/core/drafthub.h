#pragma once
#include "draftdoc.h"
#include "net.h"
#include <QDir>
#include <QSet>
#include <functional>
#include <map>
#include <memory>

// The drafts hub (packages/otso-drafts-hub): one Automerge document per draft, behind the site's
// IndieAuth token. A port of the Android app's DraftHub.kt.

struct HubProblem {
    QString message;
    bool signIn = false; // the hub turned the token down: signing in to the site again fixes it
};

class DraftHubClient {
public:
    struct Summary { QString id, title; qint64 modified = 0; bool deleted = false; QSet<QString> heads; };
    DraftHubClient(Http *http, const QString &url, std::function<QString()> token);
    // The hub's address with or without its /v1/drafts path, with https:// added when missing.
    static QString normalize(const QString &url);
    QString base() const { return m_base; }
    QUrl socketUrl(const QString &id) const;
    QUrl eventsUrl() const;
    QByteArray authorization() const;

    void list(std::function<void(QList<Summary>, std::optional<HubProblem>)> done);
    // Empty bytes and no problem: the hub doesn't have it.
    void document(const QString &id, std::function<void(QByteArray, std::optional<HubProblem>)> done);
    // Sends this device's document and answers with the hub's, which holds both sides' changes.
    void merge(const QString &id, const QByteArray &document, std::function<void(QByteArray, std::optional<HubProblem>)> done);
    void remove(const QString &id, std::function<void(std::optional<HubProblem>)> done);
private:
    void send(const QByteArray &verb, const QString &path, const QByteArray &body, const QByteArray &accept, bool allow404,
              std::function<void(const Response &, std::optional<HubProblem>)> done);
    Http *m_http;
    QString m_base;
    std::function<QString()> m_token;
};

// Where the tablet keeps each draft's document: <id>.automerge, the base (the document as the tablet's
// own copy of the draft last matched it), the heads the hub last had, and deletions still to send.
class DraftDocStore {
public:
    explicit DraftDocStore(const QString &folder);
    QByteArray load(const QString &id) const;
    void save(const QString &id, const QByteArray &doc) const;
    QByteArray base(const QString &id) const;
    void setBase(const QString &id, const QByteArray &doc) const;
    std::optional<QSet<QString>> synced(const QString &id) const;
    void setSynced(const QString &id, const QSet<QString> &heads) const;
    QStringList pendingDeletes() const;
    void setPendingDelete(const QString &id, bool pending) const;
    void remove(const QString &id) const;
private:
    QString path(const QString &id, const QString &ext) const;
    QDir m_dir;
};

class DraftHubSync {
public:
    DraftHubSync(DraftHubClient *hub, DraftDocStore *store) : m_hub(hub), m_store(store) {}
    struct Change {
        bool remove = false;
        QString id;
        Draft draft;                    // the new copy, for a save
        std::optional<Draft> previous;  // the copy the round started from; none for a new draft
        // The tablet's copy `id` is a draft the hub has under another id: `draft` (with the hub's id) takes its place.
        bool replace = false;
        // A removed copy of a draft that stays: its pictures' files may be the ones the copy that stays now uses.
        bool keepMedia = false;
        // The draft that now stands for `id` (the replacement, or the copy that stays): it takes over `id`'s GitHub files.
        QString into;
    };
    // Which GitHub file a draft came from: the 8 characters that end its file name (`<title>-<8>.md`), which other
    // devices' copies of that file start their ids with. By default the first 8 characters of the id.
    std::function<QString(const QString &id)> key;
    static QString shortId(const QString &id) { return id.left(8).toUpper(); }
    // Makes one change on the tablet, unless the draft changed there meanwhile. False leaves it for the next round.
    using Apply = std::function<bool(const Change &)>;
    struct Result { QList<Draft> saved; QStringList removed; std::optional<HubProblem> problem; };

    // The shared document for this draft, as kept on the tablet (an empty one for a new draft).
    DraftDoc &document(const QString &id);
    // The composer opens `draft` for live editing: edits made here since it last matched the document go
    // in, and the draft comes back as the document now reads, when that differs.
    std::optional<Draft> open(const Draft &draft, qint64 now);
    // The composer saved the draft: keep its document, with `base` (the document holding exactly the saved
    // draft) as the base. `inSync` when the hub has it all.
    void keep(const QString &id, bool inSync, const QByteArray &base);
    // A draft deleted or published here: the hub hears at the next round.
    void deleted(const QString &id);
    // One round: send what changed here, bring in what changed elsewhere. The open draft is left to its live session.
    void sync(const QList<Draft> &drafts, const QString &open, Apply apply, std::function<void(Result)> done);
    // The hub's address or the account changed: a running round makes no more requests and changes nothing
    // more on the tablet, and finishes as soon as its request in flight answers.
    void cancel() { m_cancelled = true; }

private:
    struct Round;
    void step(std::shared_ptr<Round> round);
    void finishLocal(std::shared_ptr<Round> round, const QString &id, const Draft &draft, const QSet<QString> &acked);
    QString keyOf(const QString &id) const { return (key ? key(id) : shortId(id)).toUpper(); }
    void pairCopies(std::shared_ptr<Round> round);
    void keepMediaOfMergedCopies(std::shared_ptr<Round> round);
    void groupCopies(std::shared_ptr<Round> round);
    void adopt(std::shared_ptr<Round> round);
    void mergeCopy(std::shared_ptr<Round> round);
    bool absorb(const QString &id, DraftDoc &doc, const Draft &draft, qint64 now);
    // Saves the document, and `acked` as the heads the hub is known to have: only those count as sent.
    void keepDocument(const QString &id, DraftDoc &doc, const QSet<QString> &acked);
    void forget(const QString &id);
    DraftHubClient *m_hub;
    DraftDocStore *m_store;
    std::map<QString, std::unique_ptr<DraftDoc>> m_docs;
    // When the composer last opened, saved or deleted each draft, on a counter rounds start from: a round
    // leaves alone a draft touched after it began, since its copy of that draft is out of date.
    void touch(const QString &id) { m_touched[id.toUpper()] = ++m_clock; }
    bool touchedSince(const QString &id, quint64 start) const { return m_touched.value(id.toUpper()) > start; }
    bool m_cancelled = false;
    quint64 m_clock = 0;
    QMap<QString, quint64> m_touched;
    // Each draft as the last round left it. A draft still the same, on a hub that still holds the same document,
    // needs nothing from the next round: no files read or written.
    QMap<QString, Draft> m_settled;
};

// Another device with the open draft, and where its caret is: `position` counts UTF-16 units in the body as
// the composer shows it (as QML's TextEdit does).
struct OtherCursor {
    QString peer, name;
    int position = 0;
    bool operator==(const OtherCursor &o) const { return peer == o.peer && name == o.name && position == o.position; }
};

// Live editing of the draft open in the composer: Automerge sync messages over the draft's socket to the
// hub. Typing goes in as edits against `seen`, the document as the composer last showed it, so a change
// that reached the document some other way is never undone by the composer's older copy.
class LiveDraft {
public:
    LiveDraft(const QString &id, DraftDoc &doc, std::function<void(const QByteArray &)> send);
    // A new socket: the hub remembers nothing of this device's last one, so the exchange starts over.
    void connected();
    // A change typed here, as the whole draft the composer shows. Returns the draft as it now reads when the
    // document also holds changes the composer hasn't shown yet.
    std::optional<Draft> edit(const Draft &draft, qint64 now);
    // A frame from the hub. Returns the draft as it now reads when someone else's change arrived.
    std::optional<Draft> receive(const QByteArray &message, const Draft &local);
    // Writes the draft as the composer saved it and answers with the document holding exactly that draft:
    // the base for DraftHubSync::keep.
    QByteArray snapshot(const Draft &draft, qint64 now);
    bool inSync();
    bool deleted() const { return m_doc.isDeleted(); }

    // Cursors (the hub's presence frames, text frames on the same socket). The composer's caret in the body
    // (UTF-16 units) as a frame to send, naming this device `name`; empty when it is where the last frame said,
    // unless `again` (a new socket, where the hub knows nothing of this device). Write the composer's text
    // with edit() first, so the caret is placed in the text it was in.
    QByteArray presence(const QString &name, int caret, bool again = false);
    // A text frame from the hub. True when someone's cursor came, moved or went.
    bool heard(const QString &text);
    // The other devices' carets, placed in the body as the composer last showed it.
    QList<OtherCursor> others() const;
    // The socket dropped: the hub tells a new one where everyone is.
    void forgetOthers() { m_presences.clear(); }
private:
    struct Presence { QString name, cursor; int index = -1; };
    QMap<QString, Presence> m_presences;
    std::optional<std::pair<QString, int>> m_shared;
    std::optional<Draft> catchUp(const Draft &local);
    void flush();
    QString m_id;
    DraftDoc &m_doc;
    DraftDoc m_seen;
    DraftSyncState m_state;
    std::function<void(const QByteArray &)> m_send;
};
