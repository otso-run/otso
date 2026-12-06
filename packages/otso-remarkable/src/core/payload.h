#pragma once
#include "model.h"
#include "social.h"
#include <QJsonObject>

// The Micropub request bodies the apps send, matching OtsoKit's Payload.swift.
namespace Payload {
// An empty string when the draft can be sent, else what to fix.
QString validate(const Draft &d);
// A JSON create request: {"type": [...], "properties": {...}}. Fills *error on failure.
QJsonObject create(const Draft &d, const Preferences &prefs, const std::optional<ThreadSupport> &thread, QString *error);
// The text of an article, with its images, as Markdown or HTML.
QString articleMarkdown(const Draft &d);
QString articleHTML(const Draft &d);
// A Micropub update that replaces or deletes only what changed since the post was fetched.
QJsonObject update(const Draft &d, const Preferences &prefs, QString *error);
// Asks the server to syndicate a published post to more targets.
QJsonObject syndicate(const QUrl &url, const QStringList &targets, const QMap<QString, QString> &texts, const QString &clearing,
                      const Preferences &prefs, QString *error);
QJsonObject syndicateThread(const QUrl &url, const QStringList &targets, const QStringList &thread, const ThreadSupport &support,
                            const Preferences &prefs, QString *error);
// Pictures placed in the text: Markdown `![alt](otso-attachment:ID)` stands for an attached file
// until it's uploaded. The fields "featured" (the main picture: an attachment id or a URL) and
// "social-photos" (one key per line) choose what goes in the post's metadata.
inline const QString AttachmentRef = QStringLiteral("otso-attachment:");
// The short key that stands for an attachment in the text (the start of its id), and whether a key
// (or a list of them) names it. Full ids work too.
inline QString keyOf(const Attachment &a) { return a.id.startsWith("http") ? a.id : a.id.left(8); }   // a fetched photo's id is its URL
inline bool names(const QString &key, const Attachment &a) { return key.size() >= 8 && a.id.startsWith(key); }
inline bool namesAny(const QStringList &keys, const Attachment &a) { for (const QString &k : keys) if (names(k, a)) return true; return false; }
// Keys of the attachments the text refers to.
QStringList inlineIds(const QString &text);
// The text with each reference replaced by the uploaded URL (or a data: URI before upload).
QString resolveRefs(const QString &text, const Draft &d);
// The URL a picture key (attachment id or URL) stands for, empty while not uploaded.
QString urlFor(const Draft &d, const QString &key);
// The `photo` property for uploaded photos.
QJsonArray photoProperty(const Draft &d);
// The values an update compares against the post as fetched.
QMap<QString, QString> editableValues(const Draft &d);
// Form-encoded pairs for the same properties, for servers that take forms or for multipart uploads.
QList<std::pair<QString, QString>> formPairs(const Draft &d, const QJsonObject &payload);
}
