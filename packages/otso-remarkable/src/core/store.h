#pragma once
#include "model.h"
#include "post.h"
#include "social.h"
#include <QDir>
#include <QJsonObject>

// Everything the app keeps on the tablet, as JSON files written atomically.
// Default root: ~/.local/share/otso-remarkable (OTSO_DATA_DIR overrides it).
class Store {
public:
    explicit Store(const QString &root = {});
    QString root() const { return m_root.path(); }
    QString mediaDir() const;

    std::optional<Account> account() const;
    QString token() const;
    bool saveAccount(const Account &a, const QString &token);
    void clearAccount();

    Preferences preferences() const;
    void savePreferences(const Preferences &p);
    ServerConfig config() const;
    void saveConfig(const ServerConfig &c);
    Library library() const;
    void saveLibrary(const Library &l);
    void deleteLibrary();
    QList<Receipt> receipts() const;
    void saveReceipts(const QList<Receipt> &r);

    QList<Draft> drafts() const; // newest first
    bool saveDraft(Draft d, bool touch = true);
    bool hasDraft(const QString &id) const;
    void deleteDraft(const QString &id, bool withMedia = true);

    QJsonObject readJson(const QString &name) const;
    bool writeJson(const QString &name, const QJsonObject &o, bool secret = false) const;
    QStringList list(const QString &dir) const;
    bool remove(const QString &name) const;
private:
    QDir m_root;
};
