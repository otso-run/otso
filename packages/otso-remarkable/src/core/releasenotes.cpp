#include "releasenotes.h"

QList<ReleaseNotes> ReleaseNotes::parse(const QString &markdown) {
    QList<ReleaseNotes> versions;
    bool inItem = false;
    for (const QString &line : markdown.split('\n')) {
        const QString text = line.trimmed();
        if (text.startsWith("## ")) { versions << ReleaseNotes{text.mid(3).trimmed(), {}}; inItem = false; }
        else if (text.startsWith("- ") && !versions.isEmpty()) { versions.last().items << text.mid(2).trimmed(); inItem = true; }
        else if (text.isEmpty()) inItem = false;
        else if (inItem) versions.last().items.last() += ' ' + text;   // an item can wrap onto more lines
    }
    return versions;
}

QList<ReleaseNotes> ReleaseNotes::unseen(const QList<ReleaseNotes> &notes, const QString &current, const QString &seen) {
    int from = -1, until = -1;
    for (int i = 0; i < notes.size(); ++i) {
        if (from < 0 && notes[i].version == current) from = i;
        if (until < 0 && notes[i].version == seen) until = i;
    }
    if (from < 0 || seen == current) return {};
    QList<ReleaseNotes> out;
    for (int i = from; i < (until > from ? until : from + 1); ++i) if (!notes[i].items.isEmpty()) out << notes[i];
    return out;
}
