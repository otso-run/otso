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
// The `photo` property for uploaded photos.
QJsonArray photoProperty(const Draft &d);
// The values an update compares against the post as fetched.
QMap<QString, QString> editableValues(const Draft &d);
// Form-encoded pairs for the same properties, for servers that take forms or for multipart uploads.
QList<std::pair<QString, QString>> formPairs(const Draft &d, const QJsonObject &payload);
}
