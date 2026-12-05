#include "wifi.h"
#include <QDBusArgument>
#include <QDBusConnection>
#include <QDBusInterface>
#include <QDBusMetaType>
#include <QDBusObjectPath>
#include <QDBusReply>
#include <algorithm>

// NetworkManager's connection settings: a{sa{sv}}.
using NMSettings = QMap<QString, QVariantMap>;
Q_DECLARE_METATYPE(NMSettings)

static const char *kService = "org.freedesktop.NetworkManager";
static const char *kRoot = "/org/freedesktop/NetworkManager";
static const char *kDevice = "org.freedesktop.NetworkManager.Device";
static const char *kWireless = "org.freedesktop.NetworkManager.Device.Wireless";
static const char *kAp = "org.freedesktop.NetworkManager.AccessPoint";
static const char *kSettings = "/org/freedesktop/NetworkManager/Settings";
static const char *kConn = "org.freedesktop.NetworkManager.Settings.Connection";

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

// Strength (0 to 100) to 0-4 bars.
static int barsFor(int strength) {
    if (strength >= 75) return 4;
    if (strength >= 55) return 3;
    if (strength >= 35) return 2;
    if (strength >= 15) return 1;
    return 0;
}

// The SSID of each saved Wi-Fi connection, by path.
static QMap<QString, QString> savedConnections() {
    QMap<QString, QString> out;
    QDBusInterface s(kService, kSettings, "org.freedesktop.NetworkManager.Settings", bus());
    QDBusReply<QList<QDBusObjectPath>> r = s.call("ListConnections");
    if (!r.isValid()) return out;
    for (const QDBusObjectPath &c : r.value()) {
        QDBusInterface conn(kService, c.path(), kConn, bus());
        QDBusReply<NMSettings> st = conn.call("GetSettings");
        if (!st.isValid()) continue;
        const NMSettings v = st.value();
        if (v.value("connection").value("type").toString() != "802-11-wireless") continue;
        out.insert(c.path(), QString::fromUtf8(v.value("802-11-wireless").value("ssid").toByteArray()));
    }
    return out;
}

Wifi::Wifi(QObject *parent) : QObject(parent) {
    qDBusRegisterMetaType<QList<QDBusObjectPath>>();
    qDBusRegisterMetaType<NMSettings>();
    m_demo = qEnvironmentVariableIsSet("OTSO_WIFI_DEMO");
    m_poll.setInterval(15000);   // the signal bars drift; a slow poll keeps them honest without many redraws
    connect(&m_poll, &QTimer::timeout, this, &Wifi::refresh);
    refresh();
    if (m_available && !m_demo) m_poll.start();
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
    if (m_device.isEmpty()) {
        QDBusInterface nm(kService, kRoot, kService, bus());
        QDBusReply<QDBusObjectPath> r = nm.call("GetDeviceByIpIface", "wlan0");
        if (!r.isValid()) { m_available = false; emit changed(); return; }
        m_device = r.value().path();
        m_available = true;
        bus().connect(kService, m_device, "org.freedesktop.DBus.Properties", "PropertiesChanged",
                      this, SLOT(propertiesChanged(QString,QVariantMap,QStringList)));
    }
    const QVariantMap nm = getAll(kRoot, kService);
    const QVariantMap dev = getAll(m_device, kDevice);
    const QVariantMap wl = getAll(m_device, kWireless);
    const uint st = dev.value("State").toUInt();
    if (!nm.value("WirelessEnabled", true).toBool() || st <= 20) m_state = "off";
    else if (st == 100) m_state = "connected";
    else if (st >= 40 && st < 100) m_state = "connecting";
    else m_state = "disconnected";

    QSet<QString> saved;
    for (const QString &s : savedConnections()) saved << s;
    const QString active = wl.value("ActiveAccessPoint").value<QDBusObjectPath>().path();
    QMap<QString, QVariantMap> best;   // strongest access point per SSID
    m_apPaths.clear();
    m_ssid.clear(); m_bars = 0;
    for (const QDBusObjectPath &a : paths(wl.value("AccessPoints"))) {
        const QVariantMap ap = getAll(a.path(), kAp);
        const QString s = QString::fromUtf8(ap.value("Ssid").toByteArray());
        if (s.isEmpty()) continue;   // hidden networks
        const int bars = barsFor(ap.value("Strength").toInt());
        const bool secure = (ap.value("Flags").toUInt() & 0x1) || ap.value("WpaFlags").toUInt() || ap.value("RsnFlags").toUInt();
        const bool isCurrent = a.path() == active;
        if (isCurrent) { m_ssid = s; m_bars = bars; }
        const bool wasCurrent = best.contains(s) && best[s].value("current").toBool();
        if (best.contains(s) && best[s].value("bars").toInt() >= bars && !isCurrent) continue;
        best[s] = QVariantMap{{"ssid", s}, {"bars", bars}, {"secure", secure}, {"saved", saved.contains(s)},
                              {"current", isCurrent || wasCurrent}};
        m_apPaths[s] = a.path();
    }
    QList<QVariantMap> list = best.values();
    std::sort(list.begin(), list.end(), [](const QVariantMap &a, const QVariantMap &b) {
        if (a.value("current").toBool() != b.value("current").toBool()) return a.value("current").toBool();
        if (a.value("saved").toBool() != b.value("saved").toBool()) return a.value("saved").toBool();
        return a.value("bars").toInt() > b.value("bars").toInt();
    });
    m_networks.clear();
    for (const QVariantMap &m : list) m_networks << m;
    if (m_state == "connected") m_message.clear();
    if (m_scanning && wl.value("LastScan").toLongLong() != m_lastScan) m_scanning = false;
    emit changed();
}

void Wifi::propertiesChanged(const QString &, const QVariantMap &props, const QStringList &) {
    if (props.contains("State") || props.contains("ActiveAccessPoint") || props.contains("AccessPoints")
        || props.contains("LastScan") || props.contains("ActiveConnection"))
        refresh();
}

void Wifi::scan() {
    if (m_demo || !m_available) return;
    m_lastScan = getAll(m_device, kWireless).value("LastScan").toLongLong();
    QDBusInterface w(kService, m_device, kWireless, bus());
    w.call("RequestScan", QVariantMap());
    m_scanning = true;
    QTimer::singleShot(12000, this, [this] { if (m_scanning) { m_scanning = false; refresh(); } });
    emit changed();
}

QStringList Wifi::savedPathsFor(const QString &ssid) const {
    QStringList out;
    const auto all = savedConnections();
    for (auto it = all.cbegin(); it != all.cend(); ++it) if (it.value() == ssid) out << it.key();
    return out;
}

void Wifi::join(const QString &ssid, const QString &password) {
    if (m_demo) { m_ssid = ssid; emit changed(); return; }
    if (!m_available) return;
    QDBusInterface nm(kService, kRoot, kService, bus());
    const QStringList saved = savedPathsFor(ssid);
    const QDBusObjectPath device(m_device);
    const QDBusObjectPath ap(m_apPaths.value(ssid, "/"));
    if (!saved.isEmpty() && password.isEmpty()) {
        QDBusReply<QDBusObjectPath> r = nm.call("ActivateConnection", QVariant::fromValue(QDBusObjectPath(saved.first())),
                                               QVariant::fromValue(device), QVariant::fromValue(ap));
        if (!r.isValid()) { setMessage("Couldn't join " + ssid + ": " + r.error().message()); return; }
    } else {
        // A new network, or a new password for a saved one: NetworkManager saves it as a keyfile.
        for (const QString &p : saved) QDBusInterface(kService, p, kConn, bus()).call("Delete");
        NMSettings s;
        s["connection"] = QVariantMap{{"id", ssid}, {"type", "802-11-wireless"}};
        s["802-11-wireless"] = QVariantMap{{"ssid", ssid.toUtf8()}, {"mode", "infrastructure"}};
        if (!password.isEmpty()) s["802-11-wireless-security"] = QVariantMap{{"key-mgmt", "wpa-psk"}, {"psk", password}};
        const QDBusMessage r = nm.call("AddAndActivateConnection", QVariant::fromValue(s), QVariant::fromValue(device), QVariant::fromValue(ap));
        if (r.type() == QDBusMessage::ErrorMessage) { setMessage("Couldn't join " + ssid + ": " + r.errorMessage()); return; }
    }
    setMessage("Joining " + ssid + "…");
    refresh();
}

void Wifi::forget(const QString &ssid) {
    if (m_demo || !m_available) return;
    for (const QString &p : savedPathsFor(ssid)) QDBusInterface(kService, p, kConn, bus()).call("Delete");
    refresh();
}
