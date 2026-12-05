#include "store.h"
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>
#include <QStandardPaths>
#include <algorithm>

Store::Store(const QString &root) {
    QString path = root;
    if (path.isEmpty()) path = qEnvironmentVariable("OTSO_DATA_DIR");
    if (path.isEmpty()) path = QDir::homePath() + "/.local/share/otso-remarkable";
    QDir().mkpath(path);
    m_root = QDir(path);
    m_root.mkpath("drafts"); m_root.mkpath("media"); m_root.mkpath("outbox");
}

QString Store::mediaDir() const { return m_root.filePath("media"); }

QJsonObject Store::readJson(const QString &name) const {
    QFile f(m_root.filePath(name));
    if (!f.open(QIODevice::ReadOnly)) return {};
    return QJsonDocument::fromJson(f.readAll()).object();
}

bool Store::writeJson(const QString &name, const QJsonObject &o, bool secret) const {
    QSaveFile f(m_root.filePath(name));
    if (!f.open(QIODevice::WriteOnly)) return false;
    if (secret) f.setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner);
    f.write(QJsonDocument(o).toJson(QJsonDocument::Compact));
    return f.commit();
}

QStringList Store::list(const QString &dir) const {
    QStringList out;
    for (const QString &f : QDir(m_root.filePath(dir)).entryList({"*.json"}, QDir::Files)) out << dir + "/" + f;
    return out;
}

bool Store::remove(const QString &name) const { return QFile::remove(m_root.filePath(name)); }

std::optional<Account> Store::account() const {
    const QJsonObject o = readJson("account.json");
    if (o.isEmpty()) return std::nullopt;
    const Account a = Account::fromJson(o["account"].toObject());
    if (!a.isValid()) return std::nullopt;
    return a;
}
QString Store::token() const { return readJson("account.json")["token"].toString(); }
bool Store::saveAccount(const Account &a, const QString &token) {
    // The token stays readable only by the tablet's root user, like a Keychain item.
    return writeJson("account.json", {{"account", a.toJson()}, {"token", token}}, true);
}
void Store::clearAccount() { remove("account.json"); remove("config.json"); deleteLibrary(); }

Preferences Store::preferences() const { return Preferences::fromJson(readJson("preferences.json")); }
void Store::savePreferences(const Preferences &p) { writeJson("preferences.json", p.toJson()); }
ServerConfig Store::config() const { return ServerConfig::fromJson(readJson("config.json")); }
void Store::saveConfig(const ServerConfig &c) { writeJson("config.json", c.toJson()); }
Library Store::library() const { return Library::fromJson(readJson("library.json")); }
void Store::saveLibrary(const Library &l) { writeJson("library.json", l.toJson()); }
void Store::deleteLibrary() { remove("library.json"); }

QList<Receipt> Store::receipts() const {
    QList<Receipt> out;
    for (const QJsonValue &v : readJson("receipts.json")["receipts"].toArray()) out << Receipt::fromJson(v.toObject());
    return out;
}
void Store::saveReceipts(const QList<Receipt> &r) {
    QJsonArray a;
    for (const Receipt &x : r.mid(0, 200)) a.append(x.toJson());
    writeJson("receipts.json", {{"receipts", a}});
}

QList<Draft> Store::drafts() const {
    QList<Draft> out;
    for (const QString &f : list("drafts")) out << Draft::fromJson(readJson(f));
    std::sort(out.begin(), out.end(), [](const Draft &a, const Draft &b) { return a.modified > b.modified; });
    return out;
}
bool Store::saveDraft(Draft d, bool touch) {
    if (touch) d.modified = QDateTime::currentDateTimeUtc();
    return writeJson("drafts/" + d.id + ".json", d.toJson());
}
bool Store::hasDraft(const QString &id) const { return QFile::exists(m_root.filePath("drafts/" + id + ".json")); }
void Store::deleteDraft(const QString &id, bool withMedia) {
    if (withMedia) {
        const Draft d = Draft::fromJson(readJson("drafts/" + id + ".json"));
        for (const Attachment &a : d.attachments) if (a.path.startsWith(mediaDir())) QFile::remove(a.path);
    }
    remove("drafts/" + id + ".json");
}
