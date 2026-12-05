#include "wifi.h"
#include <QDBusArgument>
#include <QDBusConnection>
#include <QDBusInterface>
#include <QDBusMetaType>
#include <QDBusObjectPath>
#include <QDBusReply>
#include <algorithm>

static const char *kService = "fi.w1.wpa_supplicant1";
static const char *kRoot = "/fi/w1/wpa_supplicant1";
static const char *kIface = "fi.w1.wpa_supplicant1.Interface";

static QDBusConnection bus() { return QDBusConnection::systemBus(); }

static QVariantMap getAll(const QString &path, const QString &iface) {
    QDBusInterface p(kService, path, "org.freedesktop.DBus.Properties", bus());
    QDBusReply<QVariantMap> r = p.call("GetAll", iface);
    return r.isValid() ? r.value() : QVariantMap();
}

static QList<QDBusObjectPath> paths(const QVariant &v) {
    if (v.canConvert<QDBusArgument>()) return qdbus_cast<QList<QDBusObjectPath>>(v.value<QDBusArgument>());
    return v.value<QList<QDBusObjectPath>>();
}

static QVariantMap dict(const QVariant &v) {
    if (v.canConvert<QDBusArgument>()) return qdbus_cast<QVariantMap>(v.value<QDBusArgument>());
    return v.toMap();
}

// dBm to 0-4 bars, as phones count them.
static int barsFor(int dbm) {
    if (dbm >= -55) return 4;
    if (dbm >= -66) return 3;
    if (dbm >= -77) return 2;
    if (dbm >= -88) return 1;
    return 0;
}

static QString stateName(const QString &s) {
    if (s == "completed") return "connected";
    if (s == "scanning") return "scanning";
    if (s == "authenticating" || s == "associating" || s == "associated" || s == "4way_handshake" || s == "group_handshake")
        return "connecting";
    if (s == "interface_disabled" || s == "inactive") return "off";
    return "disconnected";
}

Wifi::Wifi(QObject *parent) : QObject(parent) {
    qDBusRegisterMetaType<QList<QDBusObjectPath>>();
    m_demo = qEnvironmentVariableIsSet("OTSO_WIFI_DEMO");
    m_poll.setInterval(15000);   // the signal bars drift; a slow poll keeps them honest without redraws
    connect(&m_poll, &QTimer::timeout, this, &Wifi::refresh);
    refresh();
    if (m_available) m_poll.start();
}

void Wifi::refresh() {
    if (m_demo) {
        m_available = true; m_state = "connected"; m_ssid = "Example Home"; m_bars = 3;
        m_networks = {
            QVariantMap{{"ssid", "Example Home"}, {"bars", 3}, {"secure", true}, {"saved", true}, {"current", true}},
            QVariantMap{{"ssid", "Library Guest"}, {"bars", 2}, {"secure", false}, {"saved", false}, {"current", false}},
            QVariantMap{{"ssid", "Cafe 42"}, {"bars", 1}, {"secure", true}, {"saved", false}, {"current", false}},
        };
        emit changed();
        return;
    }
    if (m_iface.isEmpty()) {
        QDBusInterface root(kService, kRoot, kService, bus());
        QDBusReply<QDBusObjectPath> r = root.call("GetInterface", "wlan0");
        if (!r.isValid()) { m_available = false; emit changed(); return; }
        m_iface = r.value().path();
        m_available = true;
        bus().connect(kService, m_iface, kIface, "PropertiesChanged", this, SLOT(propertiesChanged(QVariantMap)));
        bus().connect(kService, m_iface, kIface, "ScanDone", this, SLOT(scanDone(bool)));
    }
    const QVariantMap p = getAll(m_iface, kIface);
    m_state = stateName(p.value("State").toString());
    m_scanning = p.value("Scanning").toBool();

    // Saved networks, by SSID (wpa_supplicant keeps the SSID in quotes).
    QSet<QString> saved;
    for (const QDBusObjectPath &n : paths(p.value("Networks"))) {
        const QVariantMap np = dict(getAll(n.path(), "fi.w1.wpa_supplicant1.Network").value("Properties"));
        QString s = np.value("ssid").toString();
        if (s.startsWith('"') && s.endsWith('"')) s = s.mid(1, s.size() - 2);
        saved << s;
    }
    const QString current = p.value("CurrentBSS").value<QDBusObjectPath>().path();
    QMap<QString, QVariantMap> best;   // strongest access point per SSID
    m_ssid.clear(); m_bars = 0;
    for (const QDBusObjectPath &b : paths(p.value("BSSs"))) {
        const QVariantMap bp = getAll(b.path(), "fi.w1.wpa_supplicant1.BSS");
        const QString s = QString::fromUtf8(bp.value("SSID").toByteArray());
        if (s.isEmpty()) continue;   // hidden networks
        const int bars = barsFor(bp.value("Signal").toInt());
        const bool secure = bp.value("Privacy").toBool() || !dict(bp.value("RSN")).value("KeyMgmt").toStringList().isEmpty();
        const bool isCurrent = b.path() == current;
        if (isCurrent) { m_ssid = s; m_bars = bars; }
        if (best.contains(s) && best[s].value("bars").toInt() >= bars && !isCurrent) continue;
        best[s] = QVariantMap{{"ssid", s}, {"bars", bars}, {"secure", secure}, {"saved", saved.contains(s)},
                              {"current", isCurrent || (best.contains(s) && best[s].value("current").toBool())}};
    }
    QList<QVariantMap> list = best.values();
    std::sort(list.begin(), list.end(), [](const QVariantMap &a, const QVariantMap &b) {
        if (a.value("current").toBool() != b.value("current").toBool()) return a.value("current").toBool();
        if (a.value("saved").toBool() != b.value("saved").toBool()) return a.value("saved").toBool();
        return a.value("bars").toInt() > b.value("bars").toInt();
    });
    m_networks.clear();
    for (const QVariantMap &m : list) m_networks << m;
    emit changed();
}

void Wifi::propertiesChanged(const QVariantMap &props) {
    if (props.contains("State") || props.contains("CurrentBSS") || props.contains("BSSs")) refresh();
    if (props.value("State").toString() == "completed") setMessage({});
}

void Wifi::scanDone(bool) { m_scanning = false; refresh(); }

void Wifi::scan() {
    if (m_demo || !m_available) return;
    QDBusInterface i(kService, m_iface, kIface, bus());
    i.call("Scan", QVariantMap{{"Type", "active"}});
    m_scanning = true;
    emit changed();
}

QString Wifi::netPathFor(const QString &ssid) const {
    const QVariantMap p = getAll(m_iface, kIface);
    for (const QDBusObjectPath &n : paths(p.value("Networks"))) {
        const QVariantMap np = dict(getAll(n.path(), "fi.w1.wpa_supplicant1.Network").value("Properties"));
        if (np.value("ssid").toString() == '"' + ssid + '"') return n.path();
    }
    return {};
}

void Wifi::join(const QString &ssid, const QString &password) {
    if (m_demo) { m_ssid = ssid; emit changed(); return; }
    if (!m_available) return;
    QDBusInterface i(kService, m_iface, kIface, bus());
    QString path = netPathFor(ssid);
    if (path.isEmpty() || !password.isEmpty()) {
        if (!path.isEmpty()) i.call("RemoveNetwork", QVariant::fromValue(QDBusObjectPath(path)));
        QVariantMap args{{"ssid", ssid}};
        if (password.isEmpty()) args["key_mgmt"] = "NONE";
        else args["psk"] = password;
        QDBusReply<QDBusObjectPath> r = i.call("AddNetwork", args);
        if (!r.isValid()) { setMessage("Couldn't add " + ssid + ": " + r.error().message()); return; }
        path = r.value().path();
    }
    QDBusReply<void> s = i.call("SelectNetwork", QVariant::fromValue(QDBusObjectPath(path)));
    if (!s.isValid()) { setMessage("Couldn't join " + ssid + ": " + s.error().message()); return; }
    i.call("SaveConfig");   // keeps it after a restart, where wpa_supplicant allows saving
    setMessage("Joining " + ssid + "…");
    refresh();
}

void Wifi::forget(const QString &ssid) {
    if (m_demo || !m_available) return;
    const QString path = netPathFor(ssid);
    if (path.isEmpty()) return;
    QDBusInterface i(kService, m_iface, kIface, bus());
    i.call("RemoveNetwork", QVariant::fromValue(QDBusObjectPath(path)));
    i.call("SaveConfig");
    refresh();
}
