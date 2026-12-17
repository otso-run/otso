#pragma once
#include "drafthub.h"
#include "store.h"
#include <QObject>
#include <QTimer>
#include <QVariant>
#include <list>
#include <memory>

#ifdef OTSO_WEBSOCKETS
class QWebSocket;
#endif

// Drafts through your own drafts hub (Settings, Drafts Hub): every draft is an Automerge document, so a
// draft changed on two devices merges, and the draft open in the composer is edited live with the others.
// While it is on, it takes over from drafts on GitHub.
class DraftHubApp : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString url READ url NOTIFY changed)
    Q_PROPERTY(bool isOn READ isOn NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool live READ live NOTIFY changed)
    Q_PROPERTY(QString status READ status NOTIFY changed)
    Q_PROPERTY(QString problem READ problem NOTIFY changed)
    // Other devices with the open draft: [{peer, name, position}], position in the body's text (UTF-16 units).
    Q_PROPERTY(QVariantList others READ others NOTIFY othersChanged)
public:
    DraftHubApp(Store *store, Http *http, QObject *parent = nullptr);
    ~DraftHubApp() override;
    QString url() const { return m_url; }
    bool isOn() const { return !m_url.isEmpty(); }
    bool busy() const { return m_busy; }
    bool live() const { return m_live; }
    QString status() const;
    QString problem() const { return m_problem; }
    QVariantList others() const;

    Q_INVOKABLE void setUrl(const QString &url);
    Q_INVOKABLE void syncNow() { soon(0); }
    Q_INVOKABLE void turnOff() { setUrl({}); }
    // The composer's caret moved in the body (UTF-16 units): the other devices hear where it is, a moment later.
    Q_INVOKABLE void caretMoved(int position);

    // Hooks the app sets.
    std::function<QString()> openDraft;                 // the composer's draft id, or empty
    std::function<void(const Draft &)> arrived;         // another device changed the open draft
    std::function<std::optional<Draft>()> current;      // the composer's draft as it stands now
    std::function<void()> draftsChanged;
    std::function<void(const QString &)> log;
    std::function<QString(const QString &)> fileKey;
    std::function<void(const QString &from, const QString &to)> moved;   // a draft's GitHub files now belong to another id    // the GitHub file a draft came from (DraftHubSync::key)

    void soon(int ms = 800);
    void deleted(const QString &id);
    // The composer.
    void opened(const Draft &draft);
    void edited(const Draft &draft);
    void saved(const Draft &draft);
    void closed(const Draft &draft);
    // Hear about other devices' changes while the app is in front.
    void listen();
    void stopListening();
    // Signed in or out: sockets and requests made with the old token stop, and new ones use the current one.
    void accountChanged();

signals:
    void changed();
    void othersChanged();

private:
    void run();
    void reset();
    bool apply(const DraftHubSync::Change &change);
    DraftHubSync *engine();
    void startLive();
    void connectLive();
    void stopLive();
    // Picks up composer changes that didn't come through edited() (drawings, pictures, targets), so a
    // merge never writes over them.
    void refresh();
    void say(const QString &line) { if (log) log("hub: " + line); }
    void share(bool again = false);
    void placeOthers();
    void clearOthers();

    Store *m_store;
    Http *m_http;
    QString m_url, m_problem;
    qint64 m_synced = 0;
    bool m_busy = false, m_again = false, m_live = false, m_listening = false;
    int m_generation = 0;
    QTimer m_soon;
    std::unique_ptr<DraftDocStore> m_docs;
    std::unique_ptr<DraftHubClient> m_client;
    std::unique_ptr<DraftHubSync> m_sync;
    // Engines for an old address whose round is still waiting on the network: their requests call back into
    // them, so each is kept until its round ends.
    struct Retired { std::unique_ptr<DraftHubClient> client; std::unique_ptr<DraftHubSync> sync; };
    std::list<Retired> m_retired;

    // The open draft's live session.
    std::optional<Draft> m_open, m_initial;
    std::unique_ptr<LiveDraft> m_session;
    QTimer m_typing, m_reconnect;
    int m_delay = 1000;
    // The caret, and the other devices' carets.
    int m_caret = -1;
    QTimer m_presence;
    QList<OtherCursor> m_others;
#ifdef OTSO_WEBSOCKETS
    QWebSocket *m_socket = nullptr;
    QWebSocket *m_events = nullptr;
    QTimer m_relisten;
#endif
};
