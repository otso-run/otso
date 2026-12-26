#include <QRegularExpression>
#include "githubsync.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QMimeDatabase>
#include <QUuid>

#ifndef OTSO_GITHUB_CLIENT_ID
#define OTSO_GITHUB_CLIENT_ID ""
#endif

// The public client ID of Otso's GitHub OAuth app (no secret: the device flow doesn't use one).
QString GitHubSync::clientId() { return QStringLiteral(OTSO_GITHUB_CLIENT_ID); }

GitHubSync::GitHubSync(Store *store, Http *http, QObject *parent) : QObject(parent), m_store(store), m_http(http) {
    const QJsonObject saved = m_store->readJson("github.json");
    m_token = saved["token"].toString();
    m_login = saved["login"].toString();
    m_mirror = DraftMirror::fromJson(m_store->readJson("github-mirror.json"));
    if (m_mirror.folder.isEmpty() && m_mirror.repository.isEmpty()) m_mirror.folder = "drafts";
    m_poll.setSingleShot(true);
    connect(&m_poll, &QTimer::timeout, this, &GitHubSync::pollToken);
    m_soon.setSingleShot(true);
    m_soon.setInterval(30000);   // a burst of saves while writing is one sync
    connect(&m_soon, &QTimer::timeout, this, &GitHubSync::syncNow);
}

QString GitHubSync::state() const {
    if (!m_userCode.isEmpty()) return "code";
    if (m_token.isEmpty()) return "off";
    if (m_mirror.repository.isEmpty()) return "choosing";
    return "on";
}

void GitHubSync::save() {
    m_store->writeJson("github.json", {{"token", m_token}, {"login", m_login}}, true);
    m_store->writeJson("github-mirror.json", m_mirror.toJson());
}

void GitHubSync::fail(const QString &message) {
    m_problem = message;
    m_busy = false;
    if (log) log("github: " + message);
    emit changed();
}

void GitHubSync::finish(const QString &status) {
    m_status = status;
    m_problem.clear();
    m_busy = false;
    emit changed();
    if (m_again) { m_again = false; soon(); }
}

// MARK: Requests

QString GitHubSync::contents(const QString &path) const {
    QStringList parts;
    for (const QString &p : path.split('/', Qt::SkipEmptyParts)) parts << QString::fromLatin1(QUrl::toPercentEncoding(p));
    return "/repos/" + m_mirror.repository + "/contents/" + parts.join('/');
}

void GitHubSync::api(const QByteArray &verb, const QString &path, const QJsonObject &body, Json done, bool raw) {
    QNetworkRequest req(QUrl("https://api.github.com" + path));
    req.setRawHeader("Authorization", "Bearer " + m_token.toUtf8());
    req.setRawHeader("Accept", raw ? "application/vnd.github.raw" : "application/vnd.github+json");
    req.setRawHeader("X-GitHub-Api-Version", "2022-11-28");
    req.setRawHeader("User-Agent", "Otso-reMarkable");
    req.setTransferTimeout(60000);
    QByteArray data;
    if (!body.isEmpty()) {
        req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        data = QJsonDocument(body).toJson(QJsonDocument::Compact);
    }
    m_http->send(req, verb, data, [done](const Response &r) { done(r.status, QJsonDocument::fromJson(r.body), r); });
}

static QString explain(int status, const QJsonDocument &doc, const Response &r) {
    if (status == 0) return "Couldn't reach GitHub. Drafts will sync when the tablet is online.";
    if (status == 401) return "Your GitHub sign-in has expired. Sign in again.";
    if (status == 403 && r.header("x-ratelimit-remaining") == "0") return "GitHub's rate limit was reached. Drafts will sync later.";
    const QString message = doc.object()["message"].toString();
    return QString("GitHub returned HTTP %1").arg(status) + (message.isEmpty() ? "." : ": " + message);
}

// MARK: Sign-in (device flow)

void GitHubSync::startSignIn() {
    if (clientId().isEmpty()) { fail("This build has no GitHub client ID."); return; }
    QNetworkRequest req(QUrl("https://github.com/login/device/code"));
    req.setRawHeader("Accept", "application/json");
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
    m_busy = true; m_problem.clear(); emit changed();
    m_http->send(req, "POST", Net::formEncode({{"client_id", clientId()}, {"scope", "repo"}}), [this](const Response &r) {
        const QJsonObject o = QJsonDocument::fromJson(r.body).object();
        if (o["device_code"].toString().isEmpty()) { fail(o["error_description"].toString(r.status ? QString("GitHub returned HTTP %1.").arg(r.status) : "Couldn't reach GitHub.")); return; }
        m_deviceCode = o["device_code"].toString();
        m_userCode = o["user_code"].toString();
        m_verification = o["verification_uri"].toString("https://github.com/login/device");
        m_interval = qMax(5, o["interval"].toInt(5));
        m_codeExpires = QDateTime::currentDateTimeUtc().addSecs(o["expires_in"].toInt(900));
        m_busy = false;
        emit changed();
        m_poll.start(m_interval * 1000);
    });
}

void GitHubSync::cancelSignIn() {
    m_poll.stop();
    m_userCode.clear(); m_deviceCode.clear();
    emit changed();
}

void GitHubSync::pollToken() {
    if (m_deviceCode.isEmpty()) return;
    if (QDateTime::currentDateTimeUtc() > m_codeExpires) { cancelSignIn(); fail("The code expired. Start again."); return; }
    QNetworkRequest req(QUrl("https://github.com/login/oauth/access_token"));
    req.setRawHeader("Accept", "application/json");
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
    m_http->send(req, "POST", Net::formEncode({{"client_id", clientId()}, {"device_code", m_deviceCode},
                                               {"grant_type", "urn:ietf:params:oauth:grant-type:device_code"}}), [this](const Response &r) {
        const QJsonObject o = QJsonDocument::fromJson(r.body).object();
        const QString error = o["error"].toString();
        if (!o["access_token"].toString().isEmpty()) {
            m_token = o["access_token"].toString();
            m_poll.stop();
            m_userCode.clear(); m_deviceCode.clear();
            api("GET", "/user", {}, [this](int status, const QJsonDocument &doc, const Response &rr) {
                if (status != 200) { fail(explain(status, doc, rr)); return; }
                m_login = doc.object()["login"].toString();
                save();
                if (log) log("github: signed in as " + m_login);
                emit changed();
                loadRepositories();
            });
            return;
        }
        if (error == "slow_down") m_interval += 5;
        if (error == "authorization_pending" || error == "slow_down" || r.status == 0) { m_poll.start(m_interval * 1000); return; }
        cancelSignIn();
        fail(error == "access_denied" ? "Sign-in was cancelled on GitHub." : error == "expired_token" ? "The code expired. Start again."
             : o["error_description"].toString("GitHub didn't finish the sign-in."));
    });
}

void GitHubSync::disconnect() {
    m_token.clear(); m_login.clear();
    m_mirror = DraftMirror();
    m_mirror.folder = "drafts";
    m_repositories.clear();
    m_store->remove("github.json");
    m_store->remove("github-mirror.json");
    m_status.clear(); m_problem.clear();
    emit changed();
}

// MARK: Choosing a repository

void GitHubSync::loadRepositories() {
    if (m_token.isEmpty()) return;
    m_busy = true; emit changed();
    api("GET", "/user/repos?per_page=100&sort=pushed", {}, [this](int status, const QJsonDocument &doc, const Response &r) {
        if (status != 200) { fail(explain(status, doc, r)); return; }
        m_repositories.clear();
        for (const QJsonValue &v : doc.array()) {
            const QJsonObject o = v.toObject();
            if (o["permissions"].toObject()["push"].toBool(true) == false) continue;   // only ones the token can write to
            m_repositories << QVariantMap{{"name", o["full_name"].toString()}, {"private", o["private"].toBool()}};
        }
        m_busy = false;
        emit changed();
    });
}

void GitHubSync::chooseRepository(const QString &fullName) {
    if (fullName == m_mirror.repository) return;
    const QString folder = m_mirror.folder.isEmpty() ? "drafts" : m_mirror.folder;
    m_mirror = DraftMirror();      // what was written to another repository doesn't apply here
    m_mirror.repository = fullName;
    m_mirror.folder = folder;
    save();
    emit changed();
    syncNow();
}

void GitHubSync::createRepository(const QString &name) {
    const QString n = name.trimmed().isEmpty() ? "otso-drafts" : name.trimmed();
    m_busy = true; emit changed();
    api("POST", "/user/repos", {{"name", n}, {"private", true}, {"auto_init", true}, {"description", "Drafts from Otso"}},
        [this](int status, const QJsonDocument &doc, const Response &r) {
            if (status != 201) { fail(explain(status, doc, r)); return; }
            m_busy = false;
            chooseRepository(doc.object()["full_name"].toString());
        });
}

void GitHubSync::setFolder(const QString &folder) {
    const QString f = DraftExport::normalizeFolder(folder);
    if (f == m_mirror.folder) return;
    const QString repo = m_mirror.repository;
    m_mirror = DraftMirror();
    m_mirror.repository = repo;
    m_mirror.folder = f;
    save();
    emit changed();
    soon();
}

// MARK: Syncing

void GitHubSync::soon() { if (isOn() && !(paused && paused())) m_soon.start(); }

void GitHubSync::syncNow() {
    if (!isOn() || (paused && paused())) return;
    m_soon.stop();
    if (m_busy) { m_again = true; return; }
    m_busy = true; m_pulled = m_pushed = 0;
    m_status = "Syncing drafts…";
    emit changed();
    listFolder();
}

// The Markdown digest of a draft as it is on the tablet now, or empty when it's gone.
QString GitHubSync::localDigest(const QString &id) const {
    for (const Draft &d : m_store->drafts())
        if (d.id == id) return DraftExport::digest(m_mirror.markdownFor(d));
    return QString();
}

void GitHubSync::listFolder() {
    m_remote.clear(); m_remoteMedia.clear();
    api("GET", contents(m_mirror.folder), {}, [this](int status, const QJsonDocument &doc, const Response &r) {
        if (status == 200) { readFolder(doc); return; }
        if (status != 404) { fail(explain(status, doc, r)); return; }
        // A missing folder means no drafts only if the repository itself is still there and readable:
        // a deleted repository or a token that lost access must never read as "every draft was deleted".
        api("GET", "/repos/" + m_mirror.repository, {}, [this](int s, const QJsonDocument &d, const Response &rr) {
            if (s != 200) { fail(explain(s, d, rr)); return; }
            readFolder(QJsonDocument(QJsonArray()));
        });
    });
}

void GitHubSync::readFolder(const QJsonDocument &doc) {
    const QString media = (m_mirror.folder.isEmpty() ? QString() : m_mirror.folder + "/") + "media";
    {
        bool hasMedia = false;
        for (const QJsonValue &v : doc.array()) {
            const QJsonObject o = v.toObject();
            if (o["type"].toString() == "file" && o["name"].toString().endsWith(".md")) m_remote[o["path"].toString()] = o["sha"].toString();
            if (o["type"].toString() == "dir" && o["path"].toString() == media) hasMedia = true;
        }
        auto plan = [this] {
            const QList<Draft> drafts = m_store->drafts();
            const DraftMirror::Pull pull = m_mirror.reconcile(m_remote, drafts, QDateTime::currentDateTimeUtc());
            const QString open = openDraft ? openDraft() : QString();
            m_pull.clear();
            for (const QString &path : pull.imports) {
                m_pull << [this, path](std::function<void()> next) {
                    readDraft(path, [this, path, next](std::optional<Draft> d, QStringList files) {
                        if (!d) { next(); return; }
                        d->id = QUuid::createUuid().toString(QUuid::WithoutBraces);
                        DraftMirror::Entry &e = m_mirror.drafts[d->id];
                        e.markdownPath = path;
                        e.files[path] = m_remote.value(path);
                        const QString prefix = m_mirror.folder.isEmpty() ? QString() : m_mirror.folder + "/";
                        for (int i = 0; i < d->attachments.size() && i < files.size(); ++i) {
                            e.attachmentPaths[d->attachments[i].id] = prefix + files[i];
                            if (!d->attachments[i].path.isEmpty()) e.files[prefix + files[i]] = m_remoteMedia.value(prefix + files[i]);
                        }
                        e.digest = DraftExport::digest(m_mirror.markdownFor(*d));
                        e.synced = QDateTime::currentDateTimeUtc();
                        m_store->saveDraft(*d);
                        ++m_pulled;
                        next();
                    });
                };
            }
            for (auto it = pull.updates.begin(); it != pull.updates.end(); ++it) {
                if (it.key() == open) continue;   // never under the cursor; it's read on a later sync
                const QString id = it.key(), path = it.value(), before = localDigest(id);
                m_pull << [this, id, path, before](std::function<void()> next) {
                    readDraft(path, [this, id, path, before, next](std::optional<Draft> d, QStringList files) {
                        if (!d) { next(); return; }
                        // Opened or edited while it was being read: keep the edit; the next sync sorts it out.
                        if ((openDraft && openDraft() == id) || localDigest(id) != before) {
                            if (log) log("sync: kept local edit to " + id);
                            next(); return;
                        }
                        d->id = id;
                        DraftMirror::Entry &e = m_mirror.drafts[id];
                        e.markdownPath = path;
                        e.files = {{path, m_remote.value(path)}};
                        e.attachmentPaths.clear();
                        const QString prefix = m_mirror.folder.isEmpty() ? QString() : m_mirror.folder + "/";
                        for (int i = 0; i < d->attachments.size() && i < files.size(); ++i) {
                            e.attachmentPaths[d->attachments[i].id] = prefix + files[i];
                            if (!d->attachments[i].path.isEmpty()) e.files[prefix + files[i]] = m_remoteMedia.value(prefix + files[i]);
                        }
                        e.digest = DraftExport::digest(m_mirror.markdownFor(*d));
                        e.synced = QDateTime::currentDateTimeUtc();
                        // The file doesn't hold the draft's place in the list, so it keeps the one it had here.
                        for (const Draft &had : m_store->drafts()) if (had.id == id) d->position = had.position;
                        m_store->deleteDraft(id);
                        m_store->saveDraft(*d);
                        ++m_pulled;
                        next();
                    });
                };
            }
            for (const QString &path : pull.conflicts) {
                // Changed on both sides: the other device's version comes in as its own draft, and this one is sent as it is.
                m_pull << [this, path](std::function<void()> next) {
                    readDraft(path, [this, next](std::optional<Draft> d, QStringList) {
                        if (d) {
                            d->id = QUuid::createUuid().toString(QUuid::WithoutBraces);
                            if (!d->title.isEmpty()) d->title += " (other device)";
                            m_store->saveDraft(*d);
                            ++m_pulled;
                        }
                        next();
                    });
                };
            }
            for (const QString &id : pull.deletions) {
                if (id == open || (openDraft && openDraft() == id)) continue;
                m_store->deleteDraft(id);
                m_mirror.drafts.remove(id);
                ++m_pulled;
            }
            for (const QString &id : pull.forget) { m_mirror.drafts[id].files.clear(); m_mirror.drafts[id].digest.clear(); }
            pullNext();
        };
        if (!hasMedia) { plan(); return; }
        api("GET", contents(media), {}, [this, plan](int s, const QJsonDocument &d, const Response &) {
            if (s == 200) for (const QJsonValue &v : d.array()) m_remoteMedia[v.toObject()["path"].toString()] = v.toObject()["sha"].toString();
            plan();
        });
    }
}

void GitHubSync::pullNext() {
    if (m_pull.isEmpty()) {
        if (m_pulled > 0 && draftsChanged) draftsChanged();
        save();
        m_steps = m_mirror.plan(m_store->drafts());
        pushNext();
        return;
    }
    auto step = m_pull.takeFirst();
    step([this] { pullNext(); });
}

void GitHubSync::readDraft(const QString &path, std::function<void(std::optional<Draft>, QStringList)> done) {
    api("GET", contents(path), {}, [this, done](int status, const QJsonDocument &, const Response &r) {
        if (status != 200) { done(std::nullopt, {}); return; }
        QStringList files;
        auto d = DraftExport::parse(QString::fromUtf8(r.body), &files);
        if (!d) { done(std::nullopt, {}); return; }
        fetchMedia(*d, files, 0, [done, files](Draft full) { done(full, files); });
    }, true);
}

// Downloads a pulled draft's pictures into the tablet's media folder, one by one.
void GitHubSync::fetchMedia(Draft d, QStringList files, int i, std::function<void(Draft)> done) {
    if (i >= d.attachments.size() || i >= files.size()) { done(d); return; }
    const QString prefix = m_mirror.folder.isEmpty() ? QString() : m_mirror.folder + "/";
    api("GET", contents(prefix + files[i]), {}, [this, d, files, i, done](int status, const QJsonDocument &, const Response &r) mutable {
        if (status == 200) {
            Attachment &a = d.attachments[i];
            const QString name = a.id.left(8) + "-" + QFileInfo(files[i]).fileName();
            const QString local = QDir(m_store->mediaDir()).filePath(name);
            QFile f(local);
            if (f.open(QIODevice::WriteOnly)) { f.write(r.body); f.close(); a.path = local; }
            if (a.mimeType.isEmpty()) a.mimeType = QMimeDatabase().mimeTypeForFile(local).name();
        }
        fetchMedia(d, files, i + 1, done);
    }, true);
}

void GitHubSync::pushNext() {
    if (m_steps.isEmpty()) {
        save();
        const QString when = QDateTime::currentDateTime().toString("h:mm ap");
        QStringList parts;
        if (m_pulled) parts << QString("%1 from GitHub").arg(m_pulled);
        if (m_pushed) parts << QString("%1 sent").arg(m_pushed);
        if (log && (m_pulled || m_pushed)) log("github: synced, " + parts.join(", "));
        finish("Synced at " + when + (parts.isEmpty() ? "" : " (" + parts.join(", ") + ")"));
        return;
    }
    DraftMirror::Step &step = m_steps.first();
    if (!step.writes.isEmpty()) {
        const DraftMirror::Write w = step.writes.takeFirst();
        QByteArray data = w.data;
        if (!w.localFile.isEmpty()) { QFile f(w.localFile); if (f.open(QIODevice::ReadOnly)) data = f.readAll(); }
        const QString id = step.id;
        const QString sha = m_mirror.drafts.value(id).files.value(w.path, m_remote.value(w.path, m_remoteMedia.value(w.path)));
        const QString message = w.path.endsWith(".md") ? (sha.isEmpty() ? "Add draft: " : "Update draft: ") + commitTitle(step)
                                                       : "Add drawing to draft: " + commitTitle(step);
        writeFile(w.path, data, sha, message, false, [this, id, path = w.path](QString newSha) {
            m_mirror.wrote(id, path, newSha);
            pushNext();
        });
        return;
    }
    if (!step.removals.isEmpty()) {
        const DraftMirror::Removal rm = step.removals.takeFirst();
        const QString id = step.id;
        const QString message = step.removesDraft() ? "Delete draft: " + commitTitle(step)
                                                    : "Remove drawing from draft: " + commitTitle(step);
        removeFile(rm.path, rm.sha, message, false, [this, id, path = rm.path] { m_mirror.removed(id, path); pushNext(); });
        return;
    }
    m_mirror.finished(step);
    ++m_pushed;
    m_steps.removeFirst();
    save();
    pushNext();
}

// A commit names what changed and which draft, as the iPhone's do: "Update draft: Groceries (reMarkable)".
QString GitHubSync::commitTitle(const DraftMirror::Step &step) {
    QString t = step.title.simplified();
    if (t.endsWith(".md")) {   // a deleted draft is known only by its file name: drop the id and dashes
        t.chop(3);
        static const QRegularExpression id("-[0-9a-f]{8}$");
        t.remove(id);
        t.replace('-', ' ');
    }
    if (t.isEmpty()) t = "Untitled";
    if (t.size() > 60) t = t.left(59) + "…";
    return t + " (reMarkable)";
}

void GitHubSync::writeFile(const QString &path, const QByteArray &data, const QString &sha, const QString &message, bool retried, std::function<void(QString)> done) {
    QJsonObject body{{"message", message}, {"content", QString::fromLatin1(data.toBase64())}};
    if (!sha.isEmpty()) body["sha"] = sha;
    api("PUT", contents(path), body, [this, path, data, message, retried, done](int status, const QJsonDocument &doc, const Response &r) {
        if (status == 200 || status == 201) { done(doc.object()["content"].toObject()["sha"].toString()); return; }
        if ((status == 409 || status == 422) && !retried) {
            // The file changed since: this device's copy wins, as on the iPhone. Look up its sha and write again.
            api("GET", contents(path), {}, [this, path, data, message, done](int s, const QJsonDocument &d, const Response &) {
                writeFile(path, data, s == 200 ? d.object()["sha"].toString() : QString(), message, true, done);
            });
            return;
        }
        fail(explain(status, doc, r));
    });
}

void GitHubSync::removeFile(const QString &path, const QString &sha, const QString &message, bool retried, std::function<void()> done) {
    api("DELETE", contents(path), {{"message", message}, {"sha", sha}},
        [this, path, message, retried, done](int status, const QJsonDocument &doc, const Response &r) {
            if (status == 200 || status == 404) { done(); return; }
            if ((status == 409 || status == 422) && !retried) {
                api("GET", contents(path), {}, [this, path, message, done](int s, const QJsonDocument &d, const Response &) {
                    if (s != 200) { done(); return; }
                    removeFile(path, d.object()["sha"].toString(), message, true, done);
                });
                return;
            }
            fail(explain(status, doc, r));
        });
}

void GitHubSync::moved(const QString &from, const QString &to) {
    m_mirror.moved(from, to);
    save();
}

QString GitHubSync::fileKey(const QString &id) const {
    static const QRegularExpression suffix("-([0-9A-Fa-f]{8})\\.md$");
    for (auto it = m_mirror.drafts.begin(); it != m_mirror.drafts.end(); ++it) {
        if (it.key().compare(id, Qt::CaseInsensitive) != 0) continue;
        QString path = it->markdownPath;
        if (path.isEmpty()) for (auto f = it->files.begin(); f != it->files.end(); ++f) if (f.key().endsWith(".md")) path = f.key();
        const QRegularExpressionMatch m = suffix.match(path);
        if (m.hasMatch()) return m.captured(1).toUpper();
        break;
    }
    return id.left(8).toUpper();
}
