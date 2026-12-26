#pragma once
#include "post.h"

// Replaces the text from `start` until `end` with `text`, and puts the cursor at `caret`.
struct TextEdit {
    int start = 0, end = 0;
    QString text;
    int caret = 0;
    QString apply(const QString &source) const { return QString(source).replace(start, end - start, text); }
};

// Someone to mention or a post to link to, offered while writing. Picking it makes `edit`.
struct Suggestion {
    QString title, detail;
    TextEdit edit;
};

// Links to the site's own posts, written like a wiki's: `[[` and part of a post's name offers the posts it could be.
// Picking one, or closing the brackets on a post's exact name, turns it into an ordinary link, so nothing that reads
// the post later needs to know about wiki links. Keep the rules the same as the Android app's PostLinks and OtsoKit's.
class PostLinks {
public:
    explicit PostLinks(const QList<Post> &posts = {});

    // The link being typed at the cursor: from its `[[` to the cursor. `label` is what follows a `|`.
    struct Query { int start, end; QString name, label; };

    // Posts that match what was typed, best first: names that start with it, then names with a word that does, then text.
    QList<Post> matching(const QString &name, int limit = 8) const;
    // What to offer at the cursor, or nothing when no link is being typed there.
    QList<Suggestion> suggestions(const QString &text, int caret, bool markdown, int limit = 8) const;
    // The edit for brackets just closed on the exact name of one post.
    std::optional<TextEdit> closed(const QString &text, int caret, bool markdown) const;

    // The post's name, or its first words when it has none.
    static QString label(const Post &post);
    static std::optional<Query> query(const QString &text, int caret);
    // The link that replaces what was typed: Markdown, or in plain text only the address.
    static TextEdit insert(const QString &text, const Query &query, const Post &post, bool markdown);
    // A Markdown link whose label and address can't end it early.
    static QString markdown(const QString &label, const QString &url);
    // Lower case without accents, for comparing.
    static QString fold(const QString &text);

private:
    struct Entry { Post post; QString label, name, words; };
    QList<Entry> m_entries;
};
