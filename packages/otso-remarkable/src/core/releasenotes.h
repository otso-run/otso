#pragma once
#include <QList>
#include <QString>
#include <QStringList>

// What changed in one version of the app, from release-notes.md: the same format as the phone apps'.
struct ReleaseNotes {
    QString version;
    QStringList items;

    // Versions are "##" headings, newest first, each with a "-" list. Other text is for people reading the file.
    static QList<ReleaseNotes> parse(const QString &markdown);
    // What to show when `current` is opened: nothing if its notes were `seen`, otherwise its notes and those of any
    // versions skipped since the one last seen. Only its own when nothing was seen before, as after installing.
    static QList<ReleaseNotes> unseen(const QList<ReleaseNotes> &notes, const QString &current, const QString &seen);
};
