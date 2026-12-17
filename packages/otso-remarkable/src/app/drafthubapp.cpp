#include "drafthubapp.h"
#include <QDateTime>
#include <QDir>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkRequest>
#ifdef OTSO_WEBSOCKETS
#include <QWebSocket>
#endif

static qint64 nowMs() { return QDateTime::currentMSecsSinceEpoch(); }

// How the tablet is named beside its cursor on the other devices.
static const QString kDeviceName = QStringLiteral("reMarkable");

DraftHubApp::DraftHubApp(Store *store, Http *http, QObject *parent) : QObject(parent), m_store(store), m_http(http) {
    const QJsonObject saved = m_store->readJson("drafthub.json");
    m_url = saved["url"].toString();
    m_synced = qint64(saved["synced"].toDouble());
    m_soon.setSingleShot(true);
    connect(&m_soon, &QTimer::timeout, this, &DraftHubApp::run);
    // Typing is written in a moment after it stops, not on every key.
    m_typing.setSingleShot(true);
    m_typing.setInterval(150);
    connect(&m_typing, &QTimer::timeout, this, [this] {
        if (!m_session || !m_open) return;
        refresh();
        if (std::optional<Draft> next = m_session->edit(*m_open, nowMs())) { m_open = *next; if (arrived) arrived(*next); }
        placeOthers();
    });
    // The caret's place goes out once it has been still for a moment, not on every key.
    m_presence.setSingleShot(true);
    m_presence.setInterval(250);
    connect(&m_presence, &QTimer::timeout, this, [this] { share(); });
    m_reconnect.setSingleShot(true);
    connect(&m_reconnect, &QTimer::timeout, this, &DraftHubApp::connectLive);
#ifdef OTSO_WEBSOCKETS
    m_relisten.setSingleShot(true);
    m_relisten.setInterval(15000);
    connect(&m_relisten, &QTimer::timeout, this, [this] { if (m_listening) listen(); });
#endif
}

DraftHubApp::~DraftHubApp() {
    stopLive();
    stopListening();
}

QString DraftHubApp::status() const {
    if (!isOn()) return {};
    if (m_busy) return QStringLiteral("Syncing…");
    if (m_live) return QStringLiteral("Live: this draft is shared as you type.");
    if (m_synced > 0) return QStringLiteral("Up to date.");
    return QStringLiteral("Not synced yet.");
}

void DraftHubApp::setUrl(const QString &value) {
    const QString next = value.trimmed().isEmpty() ? QString() : DraftHubClient::normalize(value);
    if (next == m_url) return;
    if (!next.isEmpty()) {
        const QUrl url(next);
        if (!url.isValid() || url.host().isEmpty() || !Net::secure(url)) {
            m_problem = QStringLiteral("That isn’t an https:// address the tablet can reach.");
            emit changed();
            return;
        }
    }
    m_url = next;
    m_problem.clear();
    m_store->writeJson("drafthub.json", {{"url", m_url}, {"synced", double(m_synced)}});
    reset();
    emit changed();
    if (isOn()) {
        say("on: " + m_url);
        listen();
        soon(0);
        if (m_open) opened(*m_open);
    }
}

void DraftHubApp::reset() {
    // A round still running for the old address or token changes nothing here.
    m_generation++;
    if (m_busy && m_sync) { m_sync->cancel(); m_retired.push_back({std::move(m_client), std::move(m_sync)}); }
    m_busy = false;
    m_again = false;
    m_sync.reset();
    m_client.reset();
    stopLive();
    stopListening();
}

void DraftHubApp::accountChanged() {
    if (!isOn()) return;
    const std::optional<Draft> open = m_open;
    reset();
    emit changed();
    listen();
    soon(0);
    if (open) opened(*open);
}

DraftHubSync *DraftHubApp::engine() {
    if (!isOn()) return nullptr;
    if (!m_docs) m_docs = std::make_unique<DraftDocStore>(QDir(m_store->root()).filePath("automerge"));
    if (!m_client) m_client = std::make_unique<DraftHubClient>(m_http, m_url, [this] { return m_store->token(); });
    if (!m_sync) {
        m_sync = std::make_unique<DraftHubSync>(m_client.get(), m_docs.get());
        if (fileKey) m_sync->key = fileKey;
    }
    return m_sync.get();
}

void DraftHubApp::soon(int ms) {
    if (!isOn()) return;
    if (m_busy) { m_again = true; return; }
    m_soon.start(ms);
}

void DraftHubApp::deleted(const QString &id) {
    if (DraftHubSync *sync = engine()) { sync->deleted(id); soon(); }
}

void DraftHubApp::run() {
    DraftHubSync *sync = engine();
    if (!sync) return;
    if (m_busy) { m_again = true; return; }
    m_busy = true;
    emit changed();
    const int round = m_generation;
    // The open draft is left to its live socket only while that is connected; otherwise the round sends it
    // too (apply() still won't change it under the composer, and edits arriving reach it through the session).
#ifdef OTSO_WEBSOCKETS
    const bool live = m_socket && m_socket->isValid();
#else
    const bool live = false;
#endif
    sync->sync(m_store->drafts(), live && openDraft ? openDraft() : QString(),
        [this, round](const DraftHubSync::Change &c) { return round == m_generation && apply(c); },
        [this, round, sync](DraftHubSync::Result result) {
            if (round != m_generation) {
                // A round for an old address: its engine can go once this callback has returned.
                QTimer::singleShot(0, this, [this, sync] {
                    m_retired.remove_if([sync](const Retired &r) { return r.sync.get() == sync; });
                });
                return;
            }
            m_busy = false;
            if (result.problem) {
                m_problem = result.problem->message;
                say("round failed: " + m_problem);
            } else {
                m_problem.clear();
                m_synced = nowMs();
                m_store->writeJson("drafthub.json", {{"url", m_url}, {"synced", double(m_synced)}});
                if (!result.saved.isEmpty() || !result.removed.isEmpty())
                    say(QString("round: %1 in, %2 removed").arg(result.saved.size()).arg(result.removed.size()));
            }
            emit changed();
            if (m_again) { m_again = false; soon(); }
        });
}

// Makes one change from the hub on the tablet, unless the draft changed here while the round ran or is open
// in the composer. Then it waits, and the next round merges again.
bool DraftHubApp::apply(const DraftHubSync::Change &c) {
    if (openDraft && openDraft().toUpper() == c.id.toUpper()) return false;
    std::optional<Draft> stored;
    for (const Draft &d : m_store->drafts()) if (d.id.toUpper() == c.id.toUpper()) { stored = d; break; }
    if (stored.has_value() != c.previous.has_value()) return false;
    if (stored && !DraftDocs::same(*stored, *c.previous)) return false;
    if (c.remove) m_store->deleteDraft(stored->id, !c.keepMedia);
    else if (c.replace) {
        // The hub's id takes over; the pictures stay where they are, the new copy points at them.
        // Only once the replacement is safely saved does the tablet's copy go.
        if (!m_store->saveDraft(c.draft, false)) return false;
        m_store->deleteDraft(stored->id, false);
    } else if (!m_store->saveDraft(c.draft, false)) return false;
    if (!c.into.isEmpty() && moved) moved(stored->id, c.into);
    if (draftsChanged) draftsChanged();
    return true;
}

// ---------------------------------------------------------------------------------------------
// The composer's live session

void DraftHubApp::opened(const Draft &draft) {
    stopLive();
    m_caret = -1;
    m_open = draft;
    m_initial = draft;
    DraftHubSync *sync = engine();
    if (!sync) return;
    // A new, empty draft, or a post opened for editing but not yet changed, only reaches the hub once
    // something is typed into it.
    if (!sync->document(draft.id).isEmpty() || (!draft.isBlank() && m_store->hasDraft(draft.id))) startLive();
}

void DraftHubApp::refresh() {
    if (!m_open || !current) return;
    if (std::optional<Draft> now = current(); now && now->id == m_open->id) m_open = *now;
}

void DraftHubApp::startLive() {
    DraftHubSync *sync = engine();
    if (!sync || !m_open) return;
    refresh();
    // Edits made here while away go in, and what other devices wrote since comes back.
    if (std::optional<Draft> next = sync->open(*m_open, nowMs())) { m_open = *next; if (arrived) arrived(*next); }
    m_session = std::make_unique<LiveDraft>(m_open->id, sync->document(m_open->id), [this](const QByteArray &message) {
#ifdef OTSO_WEBSOCKETS
        if (m_socket && m_socket->isValid()) m_socket->sendBinaryMessage(message);
#else
        Q_UNUSED(message);
#endif
    });
    m_delay = 1000;
    connectLive();
}

void DraftHubApp::edited(const Draft &draft) {
    if (!isOn() || !m_open || m_open->id != draft.id) return;
    m_open = draft;
    if (!m_session) {
        if (draft.isBlank() || (m_initial && DraftDocs::same(draft, *m_initial))) return;
        startLive();
    }
    m_typing.start();
}

void DraftHubApp::saved(const Draft &draft) {
    if (!m_session || !m_open || m_open->id != draft.id || !m_sync) return;
    m_open = draft;
    const QByteArray base = m_session->snapshot(draft, nowMs());
#ifdef OTSO_WEBSOCKETS
    const bool connected = m_socket && m_socket->isValid();
#else
    const bool connected = false;
#endif
    m_sync->keep(draft.id, connected && m_session->inSync(), base);
}

// ---------------------------------------------------------------------------------------------
// Cursors

QVariantList DraftHubApp::others() const {
    QVariantList out;
    for (const OtherCursor &o : m_others) out << QVariantMap{{"peer", o.peer}, {"name", o.name}, {"position", o.position}};
    return out;
}

void DraftHubApp::caretMoved(int position) {
    if (position == m_caret) return;
    m_caret = position;
    if (m_session && !m_presence.isActive()) m_presence.start();
}

void DraftHubApp::share(bool again) {
#ifdef OTSO_WEBSOCKETS
    if (!m_session || !m_open || m_caret < 0 || !m_socket || !m_socket->isValid()) return;
    // Typing not yet written goes in first, so the caret is placed in the text it is in.
    m_typing.stop();
    refresh();
    if (std::optional<Draft> next = m_session->edit(*m_open, nowMs())) { m_open = *next; if (arrived) arrived(*next); }
    const QByteArray frame = m_session->presence(kDeviceName, m_caret, again);
    if (!frame.isEmpty()) m_socket->sendTextMessage(QString::fromUtf8(frame));
    placeOthers();
#else
    Q_UNUSED(again);
#endif
}

void DraftHubApp::placeOthers() {
    const QList<OtherCursor> next = m_session ? m_session->others() : QList<OtherCursor>();
    if (next == m_others) return;
    m_others = next;
    emit othersChanged();
}

void DraftHubApp::clearOthers() {
    if (m_session) m_session->forgetOthers();
    if (m_others.isEmpty()) return;
    m_others.clear();
    emit othersChanged();
}

void DraftHubApp::closed(const Draft &draft) {
    if (m_session && m_sync && m_open && m_open->id == draft.id) {
        m_typing.stop();
        m_sync->keep(draft.id, false, m_session->snapshot(draft, nowMs()));
    }
    stopLive();
    m_open.reset();
    m_initial.reset();
    soon();
}

void DraftHubApp::connectLive() {
#ifdef OTSO_WEBSOCKETS
    if (!m_session || !m_open || !m_client) return;
    const QByteArray auth = m_client->authorization();
    if (auth.isEmpty()) return;
    if (m_socket) { m_socket->disconnect(this); m_socket->abort(); m_socket->deleteLater(); }
    m_socket = new QWebSocket(QString(), QWebSocketProtocol::VersionLatest, this);
    QWebSocket *socket = m_socket;
    connect(socket, &QWebSocket::connected, this, [this, socket] {
        if (socket != m_socket || !m_session) return;
        m_delay = 1000;
        m_live = true;
        emit changed();
        // What was typed while offline goes first.
        refresh();
        if (m_open) if (std::optional<Draft> next = m_session->edit(*m_open, nowMs())) { m_open = *next; if (arrived) arrived(*next); }
        m_session->connected();
        share(true);
    });
    connect(socket, &QWebSocket::textMessageReceived, this, [this, socket](const QString &text) {
        if (socket != m_socket || !m_session) return;
        if (m_session->heard(text)) placeOthers();
    });
    connect(socket, &QWebSocket::binaryMessageReceived, this, [this, socket](const QByteArray &message) {
        if (socket != m_socket || !m_session || !m_open) return;
        // Typing not yet written goes in first, so the merge keeps it.
        m_typing.stop();
        refresh();
        // Either step can bring in changes the composer hasn't shown (the first, ones a sync round merged).
        bool changed = false;
        if (std::optional<Draft> next = m_session->edit(*m_open, nowMs())) { m_open = *next; changed = true; }
        if (std::optional<Draft> next = m_session->receive(message, *m_open)) { m_open = *next; changed = true; }
        if (changed && arrived) arrived(*m_open);
        placeOthers();
    });
    connect(socket, &QWebSocket::disconnected, this, [this, socket] {
        if (socket != m_socket) return;
        m_live = false;
        emit changed();
        clearOthers();
        if (!m_session) return;
        m_reconnect.start(m_delay);
        m_delay = qMin(m_delay * 2, 30000);
    });
    QNetworkRequest request(m_client->socketUrl(m_open->id));
    request.setRawHeader("Authorization", auth);
    socket->open(request);
#endif
}

void DraftHubApp::stopLive() {
    m_typing.stop();
    m_presence.stop();
    clearOthers();
    m_reconnect.stop();
#ifdef OTSO_WEBSOCKETS
    if (m_socket) { m_socket->disconnect(this); m_socket->close(); m_socket->deleteLater(); m_socket = nullptr; }
#endif
    m_session.reset();
    if (m_live) { m_live = false; emit changed(); }
}

// ---------------------------------------------------------------------------------------------
// Every device hears when any draft changes

void DraftHubApp::listen() {
    m_listening = true;
#ifdef OTSO_WEBSOCKETS
    if (!engine() || m_events) return;
    const QByteArray auth = m_client->authorization();
    if (auth.isEmpty()) return;
    m_events = new QWebSocket(QString(), QWebSocketProtocol::VersionLatest, this);
    QWebSocket *events = m_events;
    connect(events, &QWebSocket::textMessageReceived, this, [this](const QString &text) {
        // {"type":"changed","draft":{"id":…}}. The draft open in the composer comes over its own socket while it is
        // connected: its typing needs no round over every draft.
        const QString id = QJsonDocument::fromJson(text.toUtf8()).object()["draft"].toObject()["id"].toString();
        if (m_live && m_open && !id.isEmpty() && id.compare(m_open->id, Qt::CaseInsensitive) == 0) return;
        soon(300);
    });
    connect(events, &QWebSocket::disconnected, this, [this, events] {
        if (events != m_events) return;
        m_events->deleteLater();
        m_events = nullptr;
        if (m_listening) m_relisten.start();
    });
    QNetworkRequest request(m_client->eventsUrl());
    request.setRawHeader("Authorization", auth);
    events->open(request);
#endif
}

void DraftHubApp::stopListening() {
    m_listening = false;
#ifdef OTSO_WEBSOCKETS
    m_relisten.stop();
    if (m_events) { m_events->disconnect(this); m_events->close(); m_events->deleteLater(); m_events = nullptr; }
#endif
}
