#pragma once
#include <QObject>
#include <QQmlEngine>
#include <QTimer>
#include <QVariantList>

// Wi-Fi status and networks, through wpa_supplicant's D-Bus API (the service the reMarkable's own
// interface uses). Scans, lists networks with their signal, and joins one, with a password when it
// needs one. On a computer without wpa_supplicant it says Wi-Fi isn't available.
// OTSO_WIFI_DEMO=1 shows made-up networks, for screenshots.
class Wifi : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(QString state READ state NOTIFY changed)          // off, scanning, connecting, connected, disconnected
    Q_PROPERTY(QString ssid READ ssid NOTIFY changed)            // the network joined, or being joined
    Q_PROPERTY(int bars READ bars NOTIFY changed)                // its signal, 0 to 4
    Q_PROPERTY(QVariantList networks READ networks NOTIFY changed)
    Q_PROPERTY(bool scanning READ scanning NOTIFY changed)
    Q_PROPERTY(QString message READ message NOTIFY changed)
public:
    explicit Wifi(QObject *parent = nullptr);
    bool available() const { return m_available; }
    QString state() const { return m_state; }
    QString ssid() const { return m_ssid; }
    int bars() const { return m_bars; }
    QVariantList networks() const { return m_networks; }
    bool scanning() const { return m_scanning; }
    QString message() const { return m_message; }

    Q_INVOKABLE void scan();
    Q_INVOKABLE void join(const QString &ssid, const QString &password);
    Q_INVOKABLE void forget(const QString &ssid);
    Q_INVOKABLE void refresh();
signals:
    void changed();
private slots:
    void propertiesChanged(const QVariantMap &props);
    void scanDone(bool ok);
private:
    QString netPathFor(const QString &ssid) const;
    void setMessage(const QString &m) { m_message = m; emit changed(); }
    bool m_demo = false;
    bool m_available = false;
    QString m_iface;            // the interface's object path
    QString m_state = "off", m_ssid, m_message;
    int m_bars = 0;
    bool m_scanning = false;
    QVariantList m_networks;
    QTimer m_poll;
};
