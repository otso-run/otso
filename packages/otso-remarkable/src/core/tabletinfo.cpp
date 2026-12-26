#include "tabletinfo.h"
#include <QDir>
#include <QFile>

QString TabletInfo::read(const QString &path) const {
    QFile f(QDir(m_root).filePath(path));
    return f.open(QIODevice::ReadOnly) ? QString::fromLatin1(f.readAll()).trimmed() : QString();
}

QStringList TabletInfo::inputs() const {
    return QDir(QDir(m_root).filePath("sys/class/input")).entryList({"event*"}, QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name);
}

bool TabletInfo::hasBit(const QString &capabilities, int bit, int wordBits) {
    const QStringList words = capabilities.split(' ', Qt::SkipEmptyParts);
    const int word = int(words.size()) - 1 - bit / wordBits;
    if (word < 0) return false;
    bool ok = false;
    const quint64 v = words[word].toULongLong(&ok, 16);
    return ok && ((v >> (bit % wordBits)) & 1);
}

// The reMarkable 2 splits this in two: max77818_battery has the capacity, max77818-charger the status.
TabletInfo::Battery TabletInfo::battery() const {
    Battery out;
    const QString base = "sys/class/power_supply/";
    for (const QString &name : QDir(QDir(m_root).filePath(base)).entryList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name)) {
        const QString status = read(base + name + "/status");
        if (status == "Charging") out.charging = true;
        if (status == "Charging" || status == "Full") out.plugged = true;
        if (read(base + name + "/type") != "Battery" || out.percent >= 0) continue;
        bool ok = false;
        const int n = read(base + name + "/capacity").toInt(&ok);
        if (ok && n >= 0 && n <= 100) out.percent = n;
    }
    if (out.percent < 0) out.charging = false;
    return out;
}

std::optional<bool> TabletInfo::keyboardAttached() const {
    const QString pogo = read("sys/pogo/status/pogo_connected");
    if (!pogo.isEmpty()) return pogo.startsWith('1');
    const QStringList devices = inputs();
    if (devices.isEmpty()) return std::nullopt;
    for (const QString &e : devices) {
        const QString keys = read("sys/class/input/" + e + "/device/capabilities/key");
        // Return, A, Z and Space: a real keyboard, not the power button or the Marker.
        if (hasBit(keys, 28) && hasBit(keys, 30) && hasBit(keys, 44) && hasBit(keys, 57)) return true;
    }
    return false;
}

TabletInfo::Cover TabletInfo::cover() const {
    for (int code : {kLid, kMachineCover})
        for (const QString &e : inputs())
            if (hasBit(read("sys/class/input/" + e + "/device/capabilities/sw"), code)) return {e, code};
    return {};
}
