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
    static const QRegularExpression list("^\\s*([-*+]|\\d+[.)])\\s");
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
