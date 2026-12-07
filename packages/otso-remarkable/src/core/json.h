#pragma once
#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <QStringList>

// Small helpers for building and reading Micropub JSON.
namespace J {
inline QJsonArray strings(const QStringList &values) {
    QJsonArray a;
    for (const QString &v : values) a.append(v);
    return a;
}
inline QJsonArray one(const QString &value) { return QJsonArray{value}; }
inline QJsonObject nested(const QString &type, const QJsonObject &properties) {
    return QJsonObject{{"type", QJsonArray{type}}, {"properties", properties}};
}
inline QStringList stringList(const QJsonValue &value) {
    QStringList out;
    for (const QJsonValue &v : value.toArray()) if (v.isString()) out << v.toString();
    return out;
}
inline QString trimmed(const QString &s) { return s.trimmed(); }
}
