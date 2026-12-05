#pragma once
#include <QObject>
#include <QPointer>
#include <QQuickTextDocument>
#include <QSyntaxHighlighter>
#include <qqml.h>

// Styles Markdown as you type, in place: headings larger and bold, **bold**, *italic*, `code`,
// quotes, lists and links. The markers stay visible in grey, so the text sent is exactly what you see.
// Only the edited paragraph is restyled, which keeps typing fast on e-ink.
class MarkdownHighlighter : public QSyntaxHighlighter {
public:
    explicit MarkdownHighlighter(QTextDocument *doc, int baseSize, QString mono);
    void setEnabled(bool on);
protected:
    void highlightBlock(const QString &text) override;
private:
    bool m_on = true;
    int m_base;
    QString m_mono;
};

// QML side: `Markdown { document: edit.textDocument; enabled: ... }`. (C++ name differs from the core Markdown namespace.)
class MarkdownStyle : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(Markdown)
    Q_PROPERTY(QQuickTextDocument *document READ document WRITE setDocument NOTIFY changed)
    Q_PROPERTY(bool enabled READ enabled WRITE setEnabled NOTIFY changed)
    Q_PROPERTY(int baseSize MEMBER m_base NOTIFY changed)
    Q_PROPERTY(QString mono MEMBER m_mono NOTIFY changed)
public:
    using QObject::QObject;
    QQuickTextDocument *document() const { return m_doc; }
    void setDocument(QQuickTextDocument *d);
    bool enabled() const { return m_enabled; }
    void setEnabled(bool on);

    // Formatting, as plain-text edits: each returns {text, start, end} for the new text and selection.
    static QVariantMap wrap(const QString &text, int start, int end, const QString &marker);
    static QVariantMap prefixLines(const QString &text, int start, int end, const QString &prefix);
    static QVariantMap heading(const QString &text, int start, int end, int level);
    static QVariantMap link(const QString &text, int start, int end);
signals:
    void changed();
private:
    QPointer<QQuickTextDocument> m_doc;
    MarkdownHighlighter *m_hl = nullptr;
    bool m_enabled = true;
    int m_base = 34;
    QString m_mono = "Noto Mono";
};
