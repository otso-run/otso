#pragma once
#include "model.h"
#include <QJsonObject>
#include <QMap>

// Drafts in a GitHub repository, in the same files as the iPhone app writes (OtsoKit's DraftMirror.swift):
// a Markdown file with YAML front matter per draft, with its pictures beside it in media/.
// The tablet also reads them back, so a draft started on another device can be finished here.
namespace DraftExport {
struct Paths { QString markdown; QStringList attachments; };
Paths paths(const Draft &d, const QString &folder);
QString markdown(const Draft &d, const QStringList &attachmentFiles = {});
QString digest(const QString &markdown);
QString quote(const QString &value);
QString slug(const QString &value);
QString extension(const Attachment &a);
// Reads a file written by markdown(). Attachments come back with remoteUrl and alt, and their
// repository paths (relative to the folder) in *files. Returns nothing when there's no front matter.
std::optional<Draft> parse(const QString &markdown, QStringList *files = nullptr);
QString normalizeFolder(const QString &folder);
}

// What has been written to (or read from) the repository for each local draft.
struct DraftMirror {
    QString repository, folder;
    struct Entry {
        QString digest;                 // of the Markdown last written or read
        QMap<QString, QString> files;   // repository path -> blob sha
        QString markdownPath;           // fixed path for drafts read from the repository (they keep their file)
        QMap<QString, QString> attachmentPaths; // attachment id -> repository path, for the same
        QDateTime synced;
        QJsonObject toJson() const;
        static Entry fromJson(const QJsonObject &o);
    };
    QMap<QString, Entry> drafts;   // local draft id -> entry

    // A draft's files, with fixed paths kept for drafts that came from the repository.
    DraftExport::Paths pathsFor(const Draft &d) const;
    QString markdownFor(const Draft &d) const;

    struct Write { QString path; QString localFile; QByteArray data; };   // data, or a local file to read
    struct Removal { QString path, sha; };
    struct Step {
        QString id, title;
        QList<Write> writes;          // attachments first, then the Markdown
        QList<Removal> removals;
        QString digest;               // empty when the draft is gone and its files are removed
        bool removesDraft() const { return digest.isEmpty(); }
    };
    // Writes and removals that make the repository match these drafts.
    QList<Step> plan(const QList<Draft> &drafts) const;
    void wrote(const QString &id, const QString &path, const QString &sha) { drafts[id].files[path] = sha; }
    void removed(const QString &id, const QString &path) { if (drafts.contains(id)) drafts[id].files.remove(path); }
    void finished(const Step &step);
    // Draft `from` became draft `to` (the drafts hub's copy of the same draft took its place): `to` keeps the
    // files `from` wrote or was read from, so a sync updates them instead of removing them. Nothing happens
    // when `to` has files of its own; then `from`'s are a second copy and go.
    void moved(const QString &from, const QString &to);

    // Reading back. `remote` is the folder's Markdown files (path -> sha).
    struct Pull {
        QStringList imports;                     // files no local draft has: new drafts from other devices
        QMap<QString, QString> updates;          // local id -> file changed elsewhere while unchanged here
        QStringList conflicts;                   // changed in both places: read in as a separate draft
        QStringList deletions;                   // local ids whose file was removed elsewhere, unchanged here
        QStringList forget;                      // local ids whose file is gone but which changed here: sent again
    };
    Pull reconcile(const QMap<QString, QString> &remote, const QList<Draft> &drafts, const QDateTime &now) const;

    QJsonObject toJson() const;
    static DraftMirror fromJson(const QJsonObject &o);
};
