#include "draftorder.h"
#include <QHash>
#include <algorithm>

namespace DraftOrder {

static constexpr double kStep = 1000;
// Neighbors closer than this have no safe room between them: the drafts around are spread out too.
static constexpr double kClose = 0.01;

QList<Place> places(const QList<Draft> &drafts) {
    QList<Place> out;
    for (const Draft &d : drafts) out << Place{d.id, d.place()};
    return out;
}

QList<Place> sorted(QList<Place> places) {
    std::stable_sort(places.begin(), places.end(), [](const Place &a, const Place &b) {
        return a.position != b.position ? a.position > b.position : a.id.toUpper() < b.id.toUpper();
    });
    return places;
}

static qsizetype indexOf(const QList<Place> &places, const QString &id) {
    for (qsizetype i = 0; i < places.size(); ++i) if (places[i].id == id) return i;
    return -1;
}

// Takes in drafts around place `at` until there is room for all of them, then spaces them evenly.
static QMap<QString, double> spread(const QString &id, qsizetype at, const QList<Place> &rest) {
    qsizetype from = at, to = at;
    while (true) {
        if (from > 0) --from;
        if (to < rest.size()) ++to;
        QStringList ids;
        for (qsizetype i = from; i < at; ++i) ids << rest[i].id;
        ids << id;
        for (qsizetype i = at; i < to; ++i) ids << rest[i].id;
        const double room = kStep * double(ids.size() + 1);
        const double first = rest.first().position;
        const double bottom = to < rest.size() ? rest[to].position : (from > 0 ? rest[from - 1].position : first) - room;
        const double top = from > 0 ? rest[from - 1].position : std::max(first, bottom + room);
        const double step = (top - bottom) / double(ids.size() + 1);
        if (step < 1) continue;
        QMap<QString, double> out;
        for (qsizetype i = 0; i < ids.size(); ++i) out[ids[i]] = top - step * double(i + 1);
        return out;
    }
}

QMap<QString, double> moving(const QString &id, const QString &above, const QString &below, const QList<Place> &places, qint64 now) {
    QList<Place> rest = sorted(places);
    rest.removeIf([&](const Place &p) { return p.id == id; });
    const qsizetype over = above.isEmpty() ? -1 : indexOf(rest, above);
    const qsizetype at = over >= 0 ? over + 1 : below.isEmpty() ? -1 : indexOf(rest, below);
    if (at < 0) return {};
    if (at == 0) return {{id, std::max(double(now), rest[0].position + 1)}};
    const double up = rest[at - 1].position;
    if (at == rest.size()) return {{id, up - kStep}};
    const double down = rest[at].position;
    if (up - down > kClose) return {{id, (up + down) / 2}};
    return spread(id, at, rest);
}

QMap<QString, double> movingToTop(const QString &id, const QList<Place> &places, qint64 now) {
    const QList<Place> all = sorted(places);
    if (all.isEmpty() || all.first().id == id) return {};
    return moving(id, {}, all.first().id, all, now);
}

Sort sortFromKey(const QString &key) {
    return key == "custom" ? Sort::Custom : key == "alphabetical" ? Sort::Alphabetical : Sort::Updated;
}

QString key(Sort sort) {
    return sort == Sort::Custom ? "custom" : sort == Sort::Alphabetical ? "alphabetical" : "updated";
}

QList<Draft> arrange(const QList<Draft> &drafts, Sort sort) {
    if (sort == Sort::Updated) return drafts;
    if (sort == Sort::Alphabetical) {
        // Titles are worked out once each: an HTML draft's comes from its text.
        QList<std::pair<QString, qsizetype>> titles;
        for (qsizetype i = 0; i < drafts.size(); ++i) titles << std::pair(drafts[i].displayTitle(), i);
        std::stable_sort(titles.begin(), titles.end(), [](const auto &a, const auto &b) { return a.first.compare(b.first, Qt::CaseInsensitive) < 0; });
        QList<Draft> out;
        for (const auto &t : std::as_const(titles)) out << drafts[t.second];
        return out;
    }
    QHash<QString, const Draft *> byId;
    for (const Draft &d : drafts) byId[d.id] = &d;
    QList<Draft> out;
    for (const Place &p : sorted(places(drafts))) out << *byId[p.id];
    return out;
}

}

namespace Tags {

QStringList list(const QString &tags) {
    QStringList out;
    for (const QString &t : tags.split(',')) if (!t.trimmed().isEmpty()) out << t.trimmed();
    return out;
}

bool contains(const QStringList &tags, const QString &tag) { return tags.contains(tag, Qt::CaseInsensitive); }

QString add(const QString &value, const QString &tags) {
    QStringList out = list(tags);
    for (QString tag : list(value)) {
        tag = tag.remove('#').trimmed();
        if (!tag.isEmpty() && !contains(out, tag)) out << tag;
    }
    return out.join(", ");
}

QString remove(const QString &tag, const QString &tags) {
    QStringList out = list(tags);
    out.removeIf([&](const QString &t) { return t.compare(tag, Qt::CaseInsensitive) == 0; });
    return out.join(", ");
}

QStringList ranked(const QStringList &all) {
    QHash<QString, int> counts;
    QHash<QString, QString> names;
    for (const QString &raw : all) {
        const QString tag = raw.trimmed(), key = tag.toLower();
        if (tag.isEmpty() || tag.startsWith("http")) continue;
        ++counts[key];
        if (!names.contains(key)) names[key] = tag;
    }
    QStringList keys = counts.keys();
    std::sort(keys.begin(), keys.end(), [&](const QString &a, const QString &b) { return counts[a] != counts[b] ? counts[a] > counts[b] : a < b; });
    QStringList out;
    for (const QString &key : std::as_const(keys)) out << names[key];
    return out;
}

QStringList active(const QStringList &picked, const QStringList &all) {
    QStringList out;
    for (const QString &tag : picked) if (contains(all, tag)) out << tag;
    return out;
}

bool matches(const QString &tags, const QStringList &picked) {
    const QStringList own = list(tags);
    return std::all_of(picked.begin(), picked.end(), [&](const QString &tag) { return contains(own, tag); });
}

}
