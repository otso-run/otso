#pragma once
#include "net.h"
#include "store.h"
#include <QObject>
#include <QTimer>

// Posts, edits and deletions waiting to reach the site. Everything published goes through here,
// so writing works offline: items are kept on the tablet and sent when the site can be reached.
struct OutboxItem {
    QString id;
    QString action; // "publish" or "delete"
    Draft draft;    // for publish
    QUrl url;       // for delete
    QString title;
    // queued: waiting to send; sending; held: the connection dropped mid-send, so it may have published;
    // failed: the site refused it.
    QString status = "queued";
    QString error;
    int attempts = 0;
    QDateTime queued = QDateTime::currentDateTimeUtc();
    QDateTime nextTry;
    QJsonObject toJson() const;
    static OutboxItem fromJson(const QJsonObject &o);
};

class Outbox : public QObject {
    Q_OBJECT
public:
    Outbox(Store *store, Http *http, QObject *parent = nullptr);
    QList<OutboxItem> items() const { return m_items; }
    int pendingCount() const;
    void enqueuePublish(const Draft &d);
    void enqueueDelete(const QUrl &url, const QString &title);
    // Sends whatever is due now. Called on a timer, after enqueueing, and from "Send now".
    void process(bool force = false);
    void retry(const QString &id);
    // Moves a held or failed post back to drafts so it can be changed, or drops a deletion.
    void returnToDrafts(const QString &id);
    bool busy() const { return m_busy; }
    void setAccount(const std::optional<Account> &a, const QString &token) { m_account = a; m_token = token; }
    void setConfig(const ServerConfig &c) { m_config = c; }
    void setPreferences(const Preferences &p) { m_prefs = p; }
    void setFormEncoded(bool f) { m_formEncoded = f; }
signals:
    void changed();
    void published(const Draft &draft, const QUrl &url);
    void deleted(const QUrl &url);
    void online(bool reachable);
private:
    void load();
    void save(const OutboxItem &item);
    void drop(const QString &id);
    void sendNext();
    void finish(OutboxItem item, const std::optional<OtsoError> &error, const Response &r);
    void uploadNext(OutboxItem item);
    void schedule();
    Store *m_store;
    Http *m_http;
    QList<OutboxItem> m_items;
    std::optional<Account> m_account;
    QString m_token;
    ServerConfig m_config;
    Preferences m_prefs;
    bool m_formEncoded = false;
    bool m_busy = false;
    QTimer m_timer;
};
