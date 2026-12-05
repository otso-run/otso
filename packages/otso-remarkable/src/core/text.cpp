#include "text.h"
#include "model.h"
#include <QRegularExpression>

namespace HTML {
QString text(const QString &html) {
    using RE = QRegularExpression;
    QString s = html;
    s.replace(RE("<(script|style)\\b[^>]*>.*?</\\1>", RE::CaseInsensitiveOption | RE::DotMatchesEverythingOption), "");
    s.replace(RE("<(br|/p|/div|/li|/h[1-6]|/blockquote|/figure)\\b[^>]*>", RE::CaseInsensitiveOption), "\n");
    s.replace(RE("<[^>]+>"), "");
    const QList<std::pair<QString, QString>> entities = {
        {"&nbsp;", " "}, {"&lt;", "<"}, {"&gt;", ">"}, {"&quot;", "\""}, {"&#39;", "'"}, {"&#x27;", "'"},
        {"&rsquo;", QString::fromUtf8("’")}, {"&lsquo;", QString::fromUtf8("‘")}, {"&ldquo;", QString::fromUtf8("“")},
        {"&rdquo;", QString::fromUtf8("”")}, {"&hellip;", QString::fromUtf8("…")}, {"&mdash;", QString::fromUtf8("—")},
        {"&ndash;", QString::fromUtf8("–")}, {"&amp;", "&"}};
    for (const auto &[entity, character] : entities) s.replace(entity, character);
    s.replace(RE("[ \\t]+"), " ");
    s.replace(RE("\\s*\\n\\s*"), "\n");
    return s.trimmed();
}

bool isPlain(const QString &html) {
    return !QRegularExpression("<(?!/?(p|br)\\b)[a-z/!]", QRegularExpression::CaseInsensitiveOption).match(html).hasMatch();
}

std::optional<std::pair<QUrl, QString>> firstImage(const QString &html) {
    using RE = QRegularExpression;
    const auto tag = RE("<img\\b[^>]*>", RE::CaseInsensitiveOption).match(html);
    if (!tag.hasMatch()) return std::nullopt;
    const QString t = tag.captured(0);
    auto attribute = [&](const QString &name) -> std::optional<QString> {
        const auto m = RE(name + "\\s*=\\s*(\"[^\"]*\"|'[^']*')", RE::CaseInsensitiveOption).match(t);
        if (!m.hasMatch()) return std::nullopt;
        const QString raw = m.captured(1);
        return text(raw.mid(1, raw.size() - 2));
    };
    const auto src = attribute("src");
    if (!src) return std::nullopt;
    const auto url = WebURL::parse(*src);
    if (!url) return std::nullopt;
    return std::make_pair(*url, attribute("alt").value_or(QString()));
}

QString escape(const QString &value) {
    QString s = value;
    s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    return s;
}
}

namespace Markdown {
QString text(const QString &source) {
    using RE = QRegularExpression;
    QString s = source;
    s.replace(RE("!\\[([^\\]]*)\\]\\([^)]*\\)"), "\\1");
    s.replace(RE("\\[([^\\]]*)\\]\\([^)]*\\)"), "\\1");
    s.replace(RE("^\\s{0,3}(#{1,6}|>|[-*+]|\\d+\\.)\\s+", RE::MultilineOption), "");
    s.replace(RE("(\\*\\*|__|\\*|`)"), "");
    return s.trimmed();
}
}
