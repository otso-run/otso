#include "postlinks.h"
#include <QRegularExpression>
#include <algorithm>

static bool startsWord(const QString &text, const QString &term) {
    for (int at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1))
        if (at == 0 || !text[at - 1].isLetterOrNumber()) return true;
    return false;
}

PostLinks::PostLinks(const QList<Post> &posts) {
    for (const Post &p : posts) {
        if (p.isDraft) continue;   // a draft has no address to link to yet
        const QString l = label(p);
        // Likes, photos without words and the like have no name to type.
        if (!l.isEmpty()) m_entries << Entry{p, l, fold(l), fold(p.text.left(400))};
    }
}

QString PostLinks::fold(const QString &text) {
    const QString apart = text.normalized(QString::NormalizationForm_KD);
    QString out;
    out.reserve(apart.size());
    for (const QChar c : apart) if (!c.isMark()) out += c;
    return out.toLower();
}

QString PostLinks::label(const Post &post) {
    const QString name = post.name.simplified();
    if (!name.isEmpty()) return name;
    const QString line = post.text.trimmed().section('\n', 0, 0).simplified();
    if (line.size() <= 60) return line;
    QString cut = line.left(60);
    if (cut.back().isHighSurrogate()) cut.chop(1);
    const int space = cut.lastIndexOf(' ');
    if (space > 0) cut.truncate(space);
    while (!cut.isEmpty() && QString(",;:. ").contains(cut.back())) cut.chop(1);
    return cut + QChar(0x2026);
}

std::optional<PostLinks::Query> PostLinks::query(const QString &text, int caret) {
    if (caret < 2 || caret > text.size()) return std::nullopt;
    const int line = text.lastIndexOf('\n', caret - 1) + 1;
    const int start = text.lastIndexOf("[[", caret - 2);
    if (start < line) return std::nullopt;
    // `![[` embeds a file in Obsidian, and `[[ ` is a shell test.
    if (start > 0 && text[start - 1] == '!') return std::nullopt;
    const QString typed = text.mid(start + 2, caret - start - 2);
    if (typed.startsWith(' ') || typed.size() > 200 || typed.contains(']') || typed.contains('[')) return std::nullopt;
    const int bar = typed.indexOf('|');
    if (bar < 0) return Query{start, caret, typed, {}};
    return Query{start, caret, typed.left(bar), typed.mid(bar + 1).trimmed()};
}

QList<Post> PostLinks::matching(const QString &name, int limit) const {
    const QString query = fold(name.trimmed());
    const QStringList terms = query.simplified().split(' ', Qt::SkipEmptyParts);
    const auto all = [&](auto test) { return std::all_of(terms.begin(), terms.end(), test); };
    // One list for each rank, in the library's order, so the newest stay first.
    QList<const Entry *> ranks[4];
    for (const Entry &e : m_entries) {
        int rank;
        if (e.name.startsWith(query)) rank = 0;
        else if (all([&](const QString &t) { return startsWord(e.name, t); })) rank = 1;
        else if (all([&](const QString &t) { return e.name.contains(t); })) rank = 2;
        else if (all([&](const QString &t) { return startsWord(e.words, t); })) rank = 3;
        else continue;
        ranks[rank] << &e;
        if (ranks[0].size() >= limit) break;
    }
    QList<Post> out;
    for (const auto &rank : ranks) for (const Entry *e : rank) if (out.size() < limit) out << e->post;
    return out;
}

QList<Suggestion> PostLinks::suggestions(const QString &text, int caret, bool markdown, int limit) const {
    QList<Suggestion> out;
    const auto q = query(text, caret);
    if (!q) return out;
    for (const Post &p : matching(q->name, limit)) {
        QString path = p.url.path();
        while (path.endsWith('/')) path.chop(1);
        out << Suggestion{label(p), path, insert(text, *q, p, markdown)};
    }
    return out;
}

std::optional<TextEdit> PostLinks::closed(const QString &text, int caret, bool markdown) const {
    if (caret < 2 || caret > text.size() || text.mid(caret - 2, 2) != "]]") return std::nullopt;
    const auto q = query(text, caret - 2);
    if (!q) return std::nullopt;
    const QString name = fold(q->name.trimmed());
    if (name.isEmpty()) return std::nullopt;
    const Entry *found = nullptr;
    for (const Entry &e : m_entries) {
        if (e.name != name) continue;
        if (found) return std::nullopt;   // two posts share the name: the person picks
        found = &e;
    }
    if (!found) return std::nullopt;
    return insert(text, *q, found->post, markdown);
}

TextEdit PostLinks::insert(const QString &text, const Query &q, const Post &post, bool asMarkdown) {
    const int end = text.mid(q.end, 2) == "]]" ? q.end + 2 : q.end;
    const QString url = post.url.toString(QUrl::FullyEncoded);
    const QString link = asMarkdown ? markdown(q.label.isEmpty() ? label(post) : q.label, url) : url;
    return {q.start, end, link, int(q.start + link.size())};
}

QString PostLinks::markdown(const QString &label, const QString &url) {
    QString name = label, address = url;
    name.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]");
    address.replace("(", "%28").replace(")", "%29").replace(" ", "%20");
    return "[" + name + "](" + address + ")";
}
