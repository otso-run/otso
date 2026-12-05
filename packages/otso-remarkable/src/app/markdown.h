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
    // Checklist items ("- [ ] "): turns the touched lines into items, or back into plain lines.
    static QVariantMap task(const QString &text, int start, int end, bool ordered = false);
    // Return at `pos` in a list, checklist, numbered list or quote: the next line starts the same way,
    // and Return on an empty item ends the list. Empty when the line is none of these.
    static QVariantMap newline(const QString &text, int pos);
    // A tap at `pos`: if it lands on a checklist item's "- [ ]", ticks or unticks it. Empty otherwise.
    static QVariantMap toggleTask(const QString &text, int pos);
    // Tab / Shift+Tab in a list: indents or outdents the touched items by four spaces. Empty when the
    // cursor isn't in a list.
    static QVariantMap indent(const QString &text, int start, int end, int dir);
    // Numbers each numbered list from 1, per indent level, keeping `start`/`end` on the same characters.
    // Alt+Up/Down: moves the lines under the selection one place up (dir -1) or down (1). A list item
    // moves with the items nested under it, past the whole neighbouring item at its level.
    static QVariantMap moveLines(const QString &text, int start, int end, int dir);
    static QString renumber(const QString &text, int *start, int *end);
signals:
    void changed();
private:
    QPointer<QQuickTextDocument> m_doc;
    MarkdownHighlighter *m_hl = nullptr;
    bool m_enabled = true;
    int m_base = 34;
    QString m_mono = "Noto Mono";
};
