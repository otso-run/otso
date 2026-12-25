#pragma once
#include "model.h"
#include <QMap>
#include <QStringList>

// The person's own order of drafts. Each draft has a position, a number of milliseconds, and the highest goes first. It
// starts as the time the draft was made, so new drafts come first, and moving a draft gives it a position between its
// new neighbors. Only the moved draft's document changes, so devices moving different drafts at once both keep their
// move. The Android app's `DraftOrder.kt` and the iOS app's `DraftOrder.swift` do the same.
namespace DraftOrder {

struct Place {
    QString id;
    double position = 0;
};

QList<Place> places(const QList<Draft> &drafts);

// `places` top first. Drafts at the same position keep one order everywhere, by id.
QList<Place> sorted(QList<Place> places);

// The new positions that put draft `id` right below `above`, or right above `below` when there is nothing above it.
// The two are its neighbors as the list shows them, which may leave drafts out (a filter or a search). Nearly always
// one position; more when drafts sit too close together to fit one between.
QMap<QString, double> moving(const QString &id, const QString &above, const QString &below, const QList<Place> &places, qint64 now);
QMap<QString, double> movingToTop(const QString &id, const QList<Place> &places, qint64 now);

// How the list is ordered. Each device picks its own; the person's own order itself is the same on every device.
enum class Sort { Updated, Alphabetical, Custom };
Sort sortFromKey(const QString &key);
QString key(Sort sort);

// `drafts`, which come newest changes first, in the order `sort` picks.
QList<Draft> arrange(const QList<Draft> &drafts, Sort sort);

}

// Tag lists as the drafts list and the tag page edit them. A draft keeps its tags as one string, with commas between.
namespace Tags {

QStringList list(const QString &tags);
bool contains(const QStringList &tags, const QString &tag);
// Adds what was typed or picked, one tag or several with commas between.
QString add(const QString &value, const QString &tags);
QString remove(const QString &tag, const QString &tags);
// Each of `all` once, in the case it first came in, most used first. Person tags, which are URLs, are left out.
QStringList ranked(const QStringList &all);
// The tags picked in a filter that some draft still has: a tag that is gone everywhere no longer hides anything.
QStringList active(const QStringList &picked, const QStringList &all);
// Whether a draft with these `tags` has every one of the `picked` ones, in any case.
bool matches(const QString &tags, const QStringList &picked);

}
