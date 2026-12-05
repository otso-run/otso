#include "markdown.h"
#include <QRegularExpression>
#include <QTextDocument>

MarkdownHighlighter::MarkdownHighlighter(QTextDocument *doc, int baseSize, QString mono)
    : QSyntaxHighlighter(doc), m_base(baseSize), m_mono(std::move(mono)) {}

void MarkdownHighlighter::setEnabled(bool on) {
    if (on == m_on) return;
    m_on = on;
    rehighlight();
}

static const QRegularExpression &taskRe();

void MarkdownHighlighter::highlightBlock(const QString &text) {
    if (!m_on) return;
    QTextCharFormat marker;
    marker.setForeground(QColor("#666666"));
    const int prev = previousBlockState();
    // Fenced code: ``` lines toggle a state carried from block to block.
    const bool fence = text.trimmed().startsWith("```");
    if (prev == 1 || fence) {
        QTextCharFormat code;
        code.setFontFamilies({m_mono});
        if (fence) code.setForeground(QColor("#666666"));
        setFormat(0, text.size(), code);
        setCurrentBlockState(fence ? (prev == 1 ? 0 : 1) : 1);
        return;
    }
    setCurrentBlockState(0);

    static const QRegularExpression heading("^(#{1,6})\\s");
    if (const auto m = heading.match(text); m.hasMatch()) {
        const int level = m.capturedLength(1);
        QTextCharFormat h;
        h.setFontWeight(QFont::Bold);
        h.setProperty(QTextFormat::FontPixelSize, level == 1 ? m_base + 12 : level == 2 ? m_base + 6 : m_base);
        setFormat(0, text.size(), h);
        QTextCharFormat hm = h;
        hm.setForeground(QColor("#666666"));
        setFormat(0, m.capturedLength(0), hm);
        return;
    }
    static const QRegularExpression quote("^\\s*>\\s?");
    if (const auto m = quote.match(text); m.hasMatch()) {
        QTextCharFormat q;
        q.setFontItalic(true);
        setFormat(0, text.size(), q);
        setFormat(0, m.capturedLength(0), marker);
    }
    // Checklist items: the box grey and bold; a ticked one struck through and grey, like a done task.
    if (const auto m = taskRe().match(text); m.hasMatch()) {
        QTextCharFormat lm = marker;
        lm.setFontWeight(QFont::Bold);
        if (m.captured(2) != " ") {
            QTextCharFormat done;
            done.setFontStrikeOut(true);
            done.setForeground(QColor("#666666"));
            setFormat(m.capturedLength(), text.size() - m.capturedLength(), done);
        }
        setFormat(0, m.capturedLength(), lm);
    }
    static const QRegularExpression list("^\\s*([-*+]|\\d+[.)])\\s(?!\\[[ xX]\\])");
    if (const auto m = list.match(text); m.hasMatch()) {
        QTextCharFormat lm = marker;
        lm.setFontWeight(QFont::Bold);
        setFormat(0, m.capturedLength(0), lm);
    }

    auto span = [&](const QRegularExpression &re, const std::function<void(QTextCharFormat &)> &style, int markLen) {
        for (auto it = re.globalMatch(text); it.hasNext();) {
            const auto m = it.next();
            QTextCharFormat f = format(m.capturedStart());
            style(f);
            setFormat(m.capturedStart(), m.capturedLength(), f);
            QTextCharFormat mk = f;
            mk.setForeground(QColor("#666666"));
            setFormat(m.capturedStart(), markLen, mk);
            setFormat(m.capturedEnd() - markLen, markLen, mk);
        }
    };
    static const QRegularExpression code("`[^`]+`");
    static const QRegularExpression bold("(\\*\\*|__)(?=\\S)(.+?)(?<=\\S)\\1");
    static const QRegularExpression italic("(?<![*_\\w])([*_])(?=\\S)([^*_]+?)(?<=\\S)\\1(?![*_\\w])");
    span(bold, [](QTextCharFormat &f) { f.setFontWeight(QFont::Bold); }, 2);
    span(italic, [](QTextCharFormat &f) { f.setFontItalic(true); }, 1);
    span(code, [this](QTextCharFormat &f) { f.setFontFamilies({m_mono}); }, 1);
    static const QRegularExpression strike("~~(?=\\S)(.+?)(?<=\\S)~~");
    span(strike, [](QTextCharFormat &f) { f.setFontStrikeOut(true); }, 2);

    // [text](url): the text underlined, the brackets and address grey.
    static const QRegularExpression linkRe("\\[([^\\]]+)\\]\\(([^)\\s]*)\\)");
    for (auto it = linkRe.globalMatch(text); it.hasNext();) {
        const auto m = it.next();
        setFormat(m.capturedStart(), m.capturedLength(), marker);
        QTextCharFormat t = format(m.capturedStart(1));
        t.setForeground(Qt::black);
        t.setFontUnderline(true);
        setFormat(m.capturedStart(1), m.capturedLength(1), t);
    }
}

void MarkdownStyle::setDocument(QQuickTextDocument *d) {
    if (d == m_doc) return;
    delete m_hl;
    m_hl = nullptr;
    m_doc = d;
    if (d && d->textDocument()) {
        m_hl = new MarkdownHighlighter(d->textDocument(), m_base, m_mono);
        m_hl->setEnabled(m_enabled);
    }
    emit changed();
}

void MarkdownStyle::setEnabled(bool on) {
    if (on == m_enabled) return;
    m_enabled = on;
    if (m_hl) m_hl->setEnabled(on);
    emit changed();
}

static QVariantMap result(const QString &t, int s, int e) { return {{"text", t}, {"start", s}, {"end", e}}; }

QVariantMap MarkdownStyle::wrap(const QString &text, int start, int end, const QString &mk) {
    const int n = mk.size();
    // Already wrapped (markers just outside or just inside the selection): unwrap.
    if (start >= n && text.mid(start - n, n) == mk && text.mid(end, n) == mk)
        return result(text.left(start - n) + text.mid(start, end - start) + text.mid(end + n), start - n, end - n);
    if (end - start >= 2 * n && text.mid(start, n) == mk && text.mid(end - n, n) == mk)
        return result(text.left(start) + text.mid(start + n, end - start - 2 * n) + text.mid(end), start, end - 2 * n);
    return result(text.left(start) + mk + text.mid(start, end - start) + mk + text.mid(end), start + n, end + n);
}

// The lines touched by [start, end]: the start of the first and the end of the last.
static std::pair<int, int> lineSpan(const QString &text, int start, int end) {
    const int a = start > 0 ? int(text.lastIndexOf('\n', start - 1)) + 1 : 0;
    int b = text.indexOf('\n', end);
    if (b < 0) b = text.size();
    return {a, b};
}

QVariantMap MarkdownStyle::prefixLines(const QString &text, int start, int end, const QString &prefix) {
    const auto [a, b] = lineSpan(text, start, end);
    QStringList lines = text.mid(a, b - a).split('\n');
    const bool numbered = prefix == "1. ";
    static const QRegularExpression num("^\\d+\\. ");
    bool all = true;
    for (const QString &l : lines) if (!(numbered ? num.match(l).hasMatch() : l.startsWith(prefix))) all = false;
    int i = 1;
    for (QString &l : lines) {
        if (all) l = numbered ? l.mid(num.match(l).capturedLength()) : l.mid(prefix.size());
        else if (numbered) l = QString::number(i++) + ". " + l;
        else l = prefix + l;
    }
    const QString block = lines.join('\n');
    const QString out = text.left(a) + block + text.mid(b);
    if (start == end) { const int c = a + block.size() - (b - end); return result(out, c, c); }
    return result(out, a, a + block.size());
}

QVariantMap MarkdownStyle::heading(const QString &text, int start, int end, int level) {
    const auto [a, b] = lineSpan(text, start, start);
    Q_UNUSED(end)
    static const QRegularExpression h("^#{1,6}\\s*");
    QString line = text.mid(a, b - a);
    const int old = h.match(line).capturedLength();
    const int current = old ? int(line.left(old).count('#')) : 0;
    line = line.mid(old);
    if (level < 0) level = current >= 3 ? 0 : current + 1; // cycles body, #, ##, ###
    if (level == current) level = 0;
    const QString pre = level > 0 ? QString(level, '#') + " " : QString();
    const QString out = text.left(a) + pre + line + text.mid(b);
    const int c = std::max(a, start - old + int(pre.size()));
    return result(out, c, c);
}

QVariantMap MarkdownStyle::link(const QString &text, int start, int end) {
    const QString sel = text.mid(start, end - start);
    const QString out = text.left(start) + "[" + sel + "]()" + text.mid(end);
    // With text selected, the cursor goes where the address is typed; without, between the brackets.
    const int c = sel.isEmpty() ? start + 1 : start + int(sel.size()) + 3;
    return result(out, c, c);
}

static const QRegularExpression &taskRe() {
    static const QRegularExpression re("^(\\s*)(?:[-*+]|\\d+[.)]) \\[([ xX])\\] ?");
    return re;
}

QVariantMap MarkdownStyle::task(const QString &text, int start, int end, bool ordered) {
    const auto [a, b] = lineSpan(text, start, end);
    QStringList lines = text.mid(a, b - a).split('\n');
    static const QRegularExpression marker("^(\\s*)([-*+]|\\d+[.)]) ");
    static const QRegularExpression numbered("^\\s*\\d+[.)] ");
    bool all = true;
    for (const QString &l : lines) {
        const auto t = taskRe().match(l);
        if (!t.hasMatch() || numbered.match(l).hasMatch() != ordered) all = false;
    }
    const QString box = ordered ? "1. [ ] " : "- [ ] ";
    int cursorShift = 0;
    for (int i = 0; i < lines.size(); i++) {
        QString &l = lines[i];
        const int before = int(l.size());
        if (all) {
            const auto m = taskRe().match(l);
            l = m.captured(1) + l.mid(m.capturedLength());
        } else if (const auto t = taskRe().match(l); t.hasMatch()) {
            l = t.captured(1) + box + l.mid(t.capturedLength());   // an item of the other kind: switch it
        } else if (const auto m = marker.match(l); m.hasMatch()) {
            l = m.captured(1) + box + l.mid(m.capturedLength());
        } else {
            l = box + l;
        }
        if (i == 0) cursorShift = int(l.size()) - before;
    }
    const QString block = lines.join('\n');
    int s = start == end ? std::max(a, start + cursorShift) : a, e = start == end ? s : a + int(block.size());
    const QString out = renumber(text.left(a) + block + text.mid(b), &s, &e);
    return result(out, s, e);
}

QVariantMap MarkdownStyle::newline(const QString &text, int pos) {
    const int a = pos > 0 ? int(text.lastIndexOf('\n', pos - 1)) + 1 : 0;
    const QString line = text.mid(a, pos - a);    // the part of the line before the cursor
    static const QRegularExpression item("^(\\s*)(?:([-*+]|\\d+[.)]) \\[[ xX]\\] |([-*+]) |(\\d+)([.)]) |(>) ?)");
    const auto m = item.match(line);
    if (!m.hasMatch()) return {};
    int b = text.indexOf('\n', pos);
    if (b < 0) b = text.size();
    const bool empty = text.mid(a, b - a).trimmed() == line.trimmed() && line.size() == m.capturedLength();
    if (empty) {
        // Return on an empty item ends the list: the marker goes, the line stays.
        int c = a, c2 = a;
        const QString out = renumber(text.left(a) + text.mid(pos), &c, &c2);
        return result(out, c, c);
    }
    QString next = m.captured(1);
    if (!m.captured(2).isEmpty()) {
        const QString mk = m.captured(2);
        next += (mk[0].isDigit() ? QString::number(mk.chopped(1).toInt() + 1) + mk.right(1) : mk) + " [ ] ";
    }
    else if (!m.captured(3).isEmpty()) next += m.captured(3) + " ";
    else if (!m.captured(4).isEmpty()) next += QString::number(m.captured(4).toInt() + 1) + m.captured(5) + " ";
    else next += "> ";
    int c = pos + 1 + int(next.size()), c2 = c;
    const QString out = renumber(text.left(pos) + "\n" + next + text.mid(pos), &c, &c2);
    return result(out, c, c);
}

QVariantMap MarkdownStyle::toggleTask(const QString &text, int pos) {
    const int a = pos > 0 ? int(text.lastIndexOf('\n', pos - 1)) + 1 : 0;
    int b = text.indexOf('\n', a);
    if (b < 0) b = text.size();
    const auto m = taskRe().match(text.mid(a, b - a));
    if (!m.hasMatch()) return {};
    const int box = a + int(m.capturedStart(2));
    if (pos < box - 1 || pos > box + 2) return {};   // only a tap on "[ ]" itself toggles
    const QString out = text.left(box) + (m.captured(2) == " " ? "x" : " ") + text.mid(box + 1);
    return result(out, b, b);   // the cursor goes to the end of the item
}

static const QRegularExpression &itemRe() {
    static const QRegularExpression re("^(\\s*)(?:[-*+] |\\d+[.)] )");
    return re;
}

QString MarkdownStyle::renumber(const QString &text, int *start, int *end) {
    static const QRegularExpression num("^(\\s*)(\\d+)([.)] )");
    QStringList lines = text.split('\n');
    QList<int> counters;      // the next number at each indent, for the list being walked
    QList<int> indents;
    int at = 0;               // where the current line starts, in the old text
    int shift = 0;            // how far the old text has moved so far
    int s = *start, e = *end;
    for (QString &l : lines) {
        const int oldLen = int(l.size());
        if (l.trimmed().isEmpty()) { counters.clear(); indents.clear(); }
        else if (const auto m = num.match(l); m.hasMatch()) {
            const int ind = int(m.capturedLength(1));
            while (!indents.isEmpty() && indents.last() > ind) { indents.removeLast(); counters.removeLast(); }
            if (indents.isEmpty() || indents.last() < ind) { indents << ind; counters << 1; }
            const QString n = QString::number(counters.last()++);
            if (n != m.captured(2)) {
                const int delta = int(n.size()) - int(m.capturedLength(2));
                const int markEnd = at + int(m.capturedEnd(2));
                if (*start >= markEnd) s += delta;
                if (*end >= markEnd) e += delta;
                l = m.captured(1) + n + l.mid(m.capturedEnd(2));
                shift += delta;
            }
        } else if (const auto m = itemRe().match(l); m.hasMatch()) {
            // a bullet at some indent closes deeper numbered lists, not this level's
            const int ind = int(m.capturedLength(1));
            while (!indents.isEmpty() && indents.last() > ind) { indents.removeLast(); counters.removeLast(); }
            if (!indents.isEmpty() && indents.last() == ind) { indents.removeLast(); counters.removeLast(); }
        } else if (!l.startsWith(' ')) { counters.clear(); indents.clear(); }
        at += oldLen + 1;
    }
    Q_UNUSED(shift)
    *start = s; *end = e;
    return lines.join('\n');
}

QVariantMap MarkdownStyle::indent(const QString &text, int start, int end, int dir) {
    const auto [a, b] = lineSpan(text, start, end);
    QStringList lines = text.mid(a, b - a).split('\n');
    if (!itemRe().match(lines.first()).hasMatch()) return {};
    int s = start, e = end, at = a, sh = 0;   // at: the line's start in the old text; sh: the shift so far
    auto place = [&](int orig, int len, int delta) {   // a position on this line, moved with its text
        return std::max(at + sh, orig + sh + delta) - 0 * len;
    };
    for (QString &l : lines) {
        const int len = int(l.size());
        int delta = 0;
        if (itemRe().match(l).hasMatch()) {
            if (dir > 0) { l = "    " + l; delta = 4; }
            else { int n = 0; while (n < 4 && n < l.size() && l[n] == ' ') n++; l = l.mid(n); delta = -n; }
        }
        if (start >= at && start <= at + len) s = place(start, len, delta);
        if (end >= at && end <= at + len) e = place(end, len, delta);
        sh += delta;
        at += len + 1;
    }
    const QString out = renumber(text.left(a) + lines.join('\n') + text.mid(b), &s, &e);
    return result(out, s, e);
}

static int indentOf(const QString &l) {
    int n = 0;
    for (QChar c : l) { if (c == ' ') n++; else if (c == '\t') n += 4; else break; }
    return n;
}

QVariantMap MarkdownStyle::moveLines(const QString &text, int start, int end, int dir) {
    const QStringList lines = text.split('\n');
    const int n = int(lines.size());
    QList<int> at;                       // where each line starts
    for (int i = 0, p = 0; i < n; ++i) { at << p; p += int(lines[i].size()) + 1; }
    auto lineAt = [&](int pos) { int i = n - 1; while (i > 0 && at[i] > pos) --i; return i; };
    auto isItem = [&](int i) { return itemRe().match(lines[i]).hasMatch(); };
    // The end of the item at i: the lines after it that are indented further (its nested items).
    auto subtreeEnd = [&](int i) {
        int j = i + 1;
        while (j < n && !lines[j].trimmed().isEmpty() && indentOf(lines[j]) > indentOf(lines[i])) ++j;
        return j;
    };
    int a = lineAt(start);
    int b = lineAt(end > start && end == at[lineAt(end)] ? end - 1 : end) + 1;   // a selection ending at a line start leaves that line out
    if (isItem(a)) b = std::max(b, subtreeEnd(a));
    if (isItem(b - 1)) b = std::max(b, subtreeEnd(b - 1));
    int c, d;                            // the neighbour that swaps places with lines [a, b)
    if (dir < 0) {
        if (a == 0) return {};
        c = a - 1; d = a;
        if (isItem(a)) {
            int k = a - 1;
            while (k >= 0 && !lines[k].trimmed().isEmpty() && indentOf(lines[k]) > indentOf(lines[a])) --k;
            if (k >= 0 && isItem(k) && indentOf(lines[k]) == indentOf(lines[a])) c = k;
        }
    } else {
        if (b >= n) return {};
        c = b; d = b + 1;
        if (isItem(a) && isItem(b) && indentOf(lines[b]) == indentOf(lines[a])) d = subtreeEnd(b);
    }
    QStringList out = lines.mid(0, std::min(a, c));
    const QStringList block = lines.mid(a, b - a), other = lines.mid(c, d - c);
    int blockAt;                         // the line the block starts on afterwards
    if (dir < 0) { blockAt = c; out << block << other; }
    else { blockAt = a + int(other.size()); out << other << block; }
    out << lines.mid(std::max(b, d));
    int newStart = 0;
    for (int i = 0; i < blockAt; ++i) newStart += int(out[i].size()) + 1;
    int s = newStart + (start - at[a]), e = newStart + (end - at[a]);
    const QString t = renumber(out.join('\n'), &s, &e);
    return result(t, s, e);
}
