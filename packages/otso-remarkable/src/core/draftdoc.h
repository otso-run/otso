#pragma once
#include "model.h"
#include <QByteArray>
#include <QJsonObject>
#include <QStringList>
#include <optional>

struct OtsoDoc;
struct OtsoSync;

// One draft as the drafts hub keeps it: an Automerge document, in the same layout as the Android app
// and the hub write (see automerge/src/lib.rs). Owns its document; moves, never copies.
class DraftDoc {
public:
    DraftDoc();
    explicit DraftDoc(OtsoDoc *doc) : m_doc(doc) {}
    DraftDoc(DraftDoc &&other) noexcept : m_doc(other.m_doc) { other.m_doc = nullptr; }
    DraftDoc &operator=(DraftDoc &&other) noexcept;
    DraftDoc(const DraftDoc &) = delete;
    DraftDoc &operator=(const DraftDoc &) = delete;
    ~DraftDoc();

    static std::optional<DraftDoc> load(const QByteArray &bytes);
    bool valid() const { return m_doc; }
    DraftDoc fork() const;
    QByteArray save() const;
    bool merge(DraftDoc &other);
    QStringList heads() const; // sorted hex

    // Writes `draft` with the smallest edits. True when anything changed. A deleted draft only comes back
    // when something in it changed.
    bool write(const Draft &draft, qint64 now) const;
    // The draft the document holds, or nothing when it is empty. `local` is this device's copy of the same
    // draft: its edit baseline, social copy, creation time and the local files of attachments it has are kept.
    std::optional<Draft> read(const QString &id, const Draft *local = nullptr) const;
    void markDeleted(qint64 now) const;
    void revive(qint64 now) const;
    bool isDeleted() const;
    bool isEmpty() const;
    qint64 modified() const;
    qint64 created() const;
    // Cursors on the body text, for the hub's presence frames; positions count Unicode code points.
    // An Automerge cursor on the character at `index`, or empty at the end of the text.
    QString cursor(int index) const;
    // Where `cursor` (or, when this document doesn't know it, `index`) is in the body, within the text; -1 when neither places it.
    int cursorIndex(const QString &cursor, int index) const;

    OtsoDoc *raw() const { return m_doc; }
private:
    OtsoDoc *m_doc = nullptr;
};

// One peer's view of a sync exchange (a socket to the hub). Owns its state.
class DraftSyncState {
public:
    DraftSyncState();
    ~DraftSyncState();
    DraftSyncState(const DraftSyncState &) = delete;
    DraftSyncState &operator=(const DraftSyncState &) = delete;
    void reset();
    // The next message for the hub, or empty when there is nothing to send.
    QByteArray generate(const DraftDoc &doc);
    bool receive(const DraftDoc &doc, const QByteArray &message);
    bool inSync(const DraftDoc &doc);
private:
    OtsoSync *m_state;
};

namespace DraftDocs {
// The front matter keys a draft writes besides type and title, as DraftExport::markdown writes them.
QJsonObject meta(const Draft &d);
// {"id", "type", "title", "body", "meta"}, and "position" when it has one: what goes into the document.
QJsonObject json(const Draft &d);
// Two drafts that would write the same document.
bool same(const Draft &a, const Draft &b);
// What a draft holds, apart from its id and its place in the list: two copies with the same fingerprint are the same draft.
QJsonObject fingerprint(const Draft &d);
}
