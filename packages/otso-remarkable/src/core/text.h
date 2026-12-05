#pragma once
#include <QString>
#include <QUrl>
#include <optional>
#include <utility>

namespace HTML {
// Visible text of an HTML fragment, with block elements as line breaks.
QString text(const QString &html);
// True when the HTML is only paragraphs and line breaks, so plain text loses nothing.
bool isPlain(const QString &html);
std::optional<std::pair<QUrl, QString>> firstImage(const QString &html);
QString escape(const QString &value);
}

namespace Markdown {
// Readable text of Markdown source, for rows and search.
QString text(const QString &source);
}
