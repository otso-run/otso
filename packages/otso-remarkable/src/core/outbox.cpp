#include "outbox.h"
#include <QUuid>
#include <QFile>
#include <algorithm>

QJsonObject OutboxItem::toJson() const {
    QJsonObject o{{"id", id}, {"action", action}, {"title", title}, {"status", status}, {"error", error}, {"attempts", attempts},
                  {"queued", queued.toUTC().toString(Qt::ISODate)}};
    if (action == "publish") o["draft"] = draft.toJson();
    if (!url.isEmpty()) o["url"] = url.toString();
    if (nextTry.isValid()) o["nextTry"] = nextTry.toUTC().toString(Qt::ISODate);
    return o;
}

OutboxItem OutboxItem::fromJson(const QJsonObject &o) {
    OutboxItem i;
    i.id = o["id"].toString(); i.action = o["action"].toString(); i.title = o["title"].toString();
    i.status = o["status"].toString("queued"); i.error = o["error"].toString(); i.attempts = o["attempts"].toInt();
    i.queued = QDateTime::fromString(o["queued"].toString(), Qt::ISODate);
    i.nextTry = QDateTime::fromString(o["nextTry"].toString(), Qt::ISODate);
    if (o.contains("draft")) i.draft = Draft::fromJson(o["draft"].toObject());
    i.url = QUrl(o["url"].toString());
    // Anything mid-send when the app stopped may have reached the site.
    if (i.status == "sending") { i.status = "held"; i.error = QString::fromUtf8("The app closed while this was sending. Check your site, then send it again or return it to drafts."); }
    return i;
}

Outbox::Outbox(Store *store, Http *http, QObject *parent) : QObject(parent), m_store(store), m_http(http) {
    load();
    m_timer.setSingleShot(true);
    connect(&m_timer, &QTimer::timeout, this, [this] { process(); });
}

void Outbox::load() {
    m_items.clear();
    for (const QString &f : m_store->list("outbox")) m_items << OutboxItem::fromJson(m_store->readJson(f));
    std::sort(m_items.begin(), m_items.end(), [](const OutboxItem &a, const OutboxItem &b) { return a.queued < b.queued; });
}

void Outbox::save(const OutboxItem &item) {
    m_store->writeJson("outbox/" + item.id + ".json", item.toJson());
    for (OutboxItem &i : m_items) if (i.id == item.id) { i = item; emit changed(); return; }
    m_items << item;
    emit changed();
}

void Outbox::drop(const QString &id) {
    m_store->remove("outbox/" + id + ".json");
    m_items.erase(std::remove_if(m_items.begin(), m_items.end(), [&](const OutboxItem &i) { return i.id == id; }), m_items.end());
    emit changed();
}

int Outbox::pendingCount() const { return int(m_items.size()); }

void Outbox::enqueuePublish(const Draft &d) {
    OutboxItem item;
    item.id = d.id; // one queue entry per draft
    item.action = "publish"; item.draft = d; item.title = d.displayTitle();
    save(item);
    // The draft now lives in the outbox; its file and media stay until it is sent.
    m_store->deleteDraft(d.id, false);
    process();
}

void Outbox::enqueueDelete(const QUrl &url, const QString &title) {
    OutboxItem item;
    item.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    item.action = "delete"; item.url = url; item.title = title;
    save(item);
    process();
}

void Outbox::retry(const QString &id) {
    for (OutboxItem &i : m_items) if (i.id == id) { i.status = "queued"; i.error.clear(); i.nextTry = QDateTime(); save(i); break; }
    process(true);
}

void Outbox::returnToDrafts(const QString &id) {
    for (const OutboxItem &i : m_items) {
        if (i.id != id || i.status == "sending") continue;
        if (i.action == "publish") m_store->saveDraft(i.draft);
        drop(id);
        return;
    }
}

void Outbox::process(bool force) {
    if (m_busy || !m_account) { schedule(); return; }
    const QDateTime now = QDateTime::currentDateTimeUtc();
    for (OutboxItem &i : m_items) if (force && i.status == "queued") i.nextTry = QDateTime();
    Q_UNUSED(now);
    sendNext();
}

void Outbox::schedule() {
    QDateTime soonest;
    for (const OutboxItem &i : m_items)
        if (i.status == "queued" && i.nextTry.isValid() && (!soonest.isValid() || i.nextTry < soonest)) soonest = i.nextTry;
    if (!soonest.isValid()) { m_timer.stop(); return; }
    m_timer.start(int(qBound(qint64(1000), QDateTime::currentDateTimeUtc().msecsTo(soonest), qint64(3600000))));
}

void Outbox::sendNext() {
    const QDateTime now = QDateTime::currentDateTimeUtc();
    for (OutboxItem item : m_items) {
        if (item.status != "queued" || (item.nextTry.isValid() && item.nextTry > now)) continue;
        if (item.action == "publish" && !item.draft.accountUrl.isEmpty() && item.draft.accountUrl != m_account->me) {
            item.status = "failed"; item.error = "This post belongs to " + item.draft.accountUrl.host() + ".";
            save(item); continue;
        }
        m_busy = true;
        item.status = "sending"; ++item.attempts;
        save(item);
        MicropubClient client(m_http, m_account->micropub, m_token);
        if (item.action == "delete") {
            client.remove(item.url, [this, item](std::optional<OtsoError> e, const Response &r) { finish(item, e, r); });
        } else {
            uploadNext(item);
        }
        return;
    }
    schedule();
}

void Outbox::uploadNext(OutboxItem item) {
    MicropubClient client(m_http, m_account->micropub, m_token);
    if (!m_config.mediaEndpoint.isEmpty()) {
        for (int i = 0; i < item.draft.attachments.size(); ++i) {
            if (!item.draft.attachments[i].remoteUrl.isEmpty()) continue;
            client.upload(item.draft.attachments[i], m_config.mediaEndpoint, [this, item, i](QUrl url, std::optional<OtsoError> e, const Response &r) mutable {
                if (e) { finish(item, e, r); return; }
                // Uploaded files survive a retry without uploading twice.
                item.draft.attachments[i].remoteUrl = url;
                save(item);
                uploadNext(item);
            });
            return;
        }
    }
    auto done = [this, item](QUrl url, std::optional<OtsoError> e, const Response &r) {
        OutboxItem sent = item;
        sent.url = url;
        finish(sent, e, r);
    };
    if (!item.draft.editUrl.isEmpty()) client.update(item.draft, m_prefs, done);
    else client.create(item.draft, m_prefs, m_config.thread, m_formEncoded, done);
}

void Outbox::finish(OutboxItem item, const std::optional<OtsoError> &error, const Response &r) {
    m_busy = false;
    if (!error) {
        drop(item.id);
        emit online(true);
        if (item.action == "delete") emit deleted(item.url);
        else {
            for (const Attachment &a : item.draft.attachments) if (a.path.startsWith(m_store->mediaDir())) QFile::remove(a.path);
            emit published(item.draft, item.url);
        }
        sendNext();
        return;
    }
    const int status = error->status;
    if (status == 0 && r.surelyUnsent()) {
        // Offline: try again later, backing off up to 10 minutes.
        emit online(false);
        item.status = "queued";
        item.error = error->message;
        item.nextTry = QDateTime::currentDateTimeUtc().addSecs(qMin(600, 15 << qMin(item.attempts, 6)));
        save(item);
        schedule();
        return;
    }
    if (status == 0 && r.status == 0 && error->message.startsWith("The connection dropped")) {
        // The site may have received it; don't risk posting twice.
        item.status = "held";
        item.error = error->message + QString::fromUtf8(" It may have published. Check your site, then send it again or return it to drafts.");
    } else if (status == 408 || status == 429 || status >= 500) {
        item.status = "queued";
        item.error = error->message;
        item.nextTry = QDateTime::currentDateTimeUtc().addSecs(qMin(600, 30 << qMin(item.attempts, 5)));
    } else {
        item.status = "failed";
        item.error = error->message;
    }
    save(item);
    sendNext();
}
