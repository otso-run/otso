#pragma once
#include "draftsync.h"
#include "net.h"
#include "store.h"
#include <QObject>
#include <QTimer>
#include <QVariantList>
#include <functional>
#include <qqml.h>

// Drafts on GitHub, both ways: the tablet's drafts are written to a repository in the iPhone app's
// format, and drafts written there by other devices are read in. Sign-in is GitHub's device flow:
// the tablet shows a code to enter at github.com/login/device, so no password or token is typed here.
class GitHubSync : public QObject {
    Q_OBJECT
    QML_ANONYMOUS
    Q_PROPERTY(QString state READ state NOTIFY changed)          // off, code, choosing, on
    Q_PROPERTY(QString login READ login NOTIFY changed)
    Q_PROPERTY(QString repository READ repository NOTIFY changed)
    Q_PROPERTY(QString folder READ folder NOTIFY changed)
    Q_PROPERTY(QString userCode READ userCode NOTIFY changed)
    Q_PROPERTY(QString verificationUrl READ verificationUrl NOTIFY changed)
    Q_PROPERTY(QVariantList repositories READ repositories NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString status READ status NOTIFY changed)
    Q_PROPERTY(QString problem READ problem NOTIFY changed)
public:
    GitHubSync(Store *store, Http *http, QObject *parent = nullptr);
    // Set by the app: the draft open in the editor is never replaced under the cursor.
    std::function<QString()> openDraft;
    std::function<bool()> paused;           // the drafts hub has taken over
    std::function<void()> draftsChanged;
    std::function<void(const QString &)> log;

    QString state() const;
    QString login() const { return m_login; }
    QString repository() const { return m_mirror.repository; }
    QString folder() const { return m_mirror.folder; }
    // The 8 characters that end the name of the file a draft came from (`<title>-<8>.md`), or the id's first 8.
    QString fileKey(const QString &id) const;
    // The drafts hub put draft `to` in place of `from`: `to` takes over `from`'s files in the repository.
    void moved(const QString &from, const QString &to);
    QString userCode() const { return m_userCode; }
    QString verificationUrl() const { return m_verification; }
    QVariantList repositories() const { return m_repositories; }
    bool busy() const { return m_busy; }
    QString status() const { return m_status; }
    QString problem() const { return m_problem; }
    bool isOn() const { return !m_token.isEmpty() && !m_mirror.repository.isEmpty(); }

    Q_INVOKABLE void startSignIn();
    Q_INVOKABLE void cancelSignIn();
    Q_INVOKABLE void loadRepositories();
    Q_INVOKABLE void chooseRepository(const QString &fullName);
    Q_INVOKABLE void createRepository(const QString &name);
    Q_INVOKABLE void setFolder(const QString &folder);
    Q_INVOKABLE void syncNow();
    Q_INVOKABLE void disconnect();
    // After a draft is saved: syncs a little later, so a burst of saves is one sync.
    void soon();

    static QString clientId();
signals:
    void changed();

private:
    using Json = std::function<void(int status, const QJsonDocument &doc, const Response &r)>;
    void api(const QByteArray &verb, const QString &path, const QJsonObject &body, Json done, bool raw = false);
    QString contents(const QString &path) const;
    void pollToken();
    void save();
    void fail(const QString &message);
    void finish(const QString &status);

    // The steps of one sync, run one after another.
    void listFolder();
    void pullNext();
    void readFolder(const QJsonDocument &doc);
    QString localDigest(const QString &id) const;
    void readDraft(const QString &path, std::function<void(std::optional<Draft>, QStringList files)> done);
    void fetchMedia(Draft d, QStringList files, int i, std::function<void(Draft)> done);
    void pushNext();
    static QString commitTitle(const DraftMirror::Step &step);
    void writeFile(const QString &path, const QByteArray &data, const QString &sha, const QString &message, bool retried, std::function<void(QString sha)> done);
    void removeFile(const QString &path, const QString &sha, const QString &message, bool retried, std::function<void()> done);

    Store *m_store;
    Http *m_http;
    QString m_token, m_login, m_userCode, m_verification, m_deviceCode, m_status, m_problem;
    int m_interval = 5;
    QTimer m_poll, m_soon;
    QDateTime m_codeExpires;
    QVariantList m_repositories;
    DraftMirror m_mirror;
    bool m_busy = false, m_again = false;

    // One sync's work.
    QMap<QString, QString> m_remote, m_remoteMedia;   // path -> sha
    QList<std::function<void(std::function<void()>)>> m_pull;
    QList<DraftMirror::Step> m_steps;
    int m_pulled = 0, m_pushed = 0;
};
