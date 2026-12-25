#include "tabletinfo.h"
#include <QDir>
#include <QFile>
#include <QTemporaryDir>
#include <QTest>

// Reads a made-up /sys, laid out as on a reMarkable 2.
class TabletInfoTest : public QObject {
    Q_OBJECT
    static void put(const QTemporaryDir &d, const QString &path, const QByteArray &text) {
        const QString p = d.filePath(path);
        QVERIFY(QDir().mkpath(QFileInfo(p).path()));
        QFile f(p);
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write(text + "\n");
    }
    // A capabilities line for this machine's word size with these bits set.
    static QByteArray bits(const QList<int> &set) {
        const int w = 8 * int(sizeof(long));
        QList<quint64> words(256 / w, 0);
        for (int b : set) words[b / w] |= quint64(1) << (b % w);
        QByteArrayList out;
        for (int i = int(words.size()) - 1; i >= 0; --i) if (words[i] || !out.isEmpty() || i == 0) out << QByteArray::number(words[i], 16);
        return out.join(' ');
    }
private slots:
    void capabilityBits() {
        QVERIFY(TabletInfo::hasBit("1", 0, 32));
        QVERIFY(!TabletInfo::hasBit("1", 1, 32));
        QVERIFY(TabletInfo::hasBit("10001", 16, 32));
        QVERIFY(TabletInfo::hasBit("100000 0 0 0", 116, 32));   // KEY_POWER on a 32-bit tablet
        QVERIFY(!TabletInfo::hasBit("100000 0 0 0", 20, 32));
        QVERIFY(!TabletInfo::hasBit("", 0, 32));
    }
    void batteryIsReadFromTwoSupplies() {
        QTemporaryDir d;
        put(d, "sys/class/power_supply/max77818-charger/type", "Mains");
        put(d, "sys/class/power_supply/max77818-charger/status", "Charging");
        put(d, "sys/class/power_supply/max77818_battery/type", "Battery");
        put(d, "sys/class/power_supply/max77818_battery/capacity", "62");
        auto b = TabletInfo(d.path()).battery();
        QCOMPARE(b.percent, 62);
        QVERIFY(b.charging);
        put(d, "sys/class/power_supply/max77818-charger/status", "Not charging");
        b = TabletInfo(d.path()).battery();
        QVERIFY(!b.charging);
        QVERIFY(!b.plugged);
        put(d, "sys/class/power_supply/max77818-charger/status", "Full");   // full, and still on its cable
        b = TabletInfo(d.path()).battery();
        QVERIFY(!b.charging);
        QVERIFY(b.plugged);
    }
    void noBattery() {
        QTemporaryDir d;
        QCOMPARE(TabletInfo(d.path()).battery().percent, -1);
        QVERIFY(!TabletInfo(d.path()).keyboardAttached().has_value());
        QVERIFY(TabletInfo(d.path()).cover().event.isEmpty());
    }
    void folioConnectorDecides() {
        QTemporaryDir d;
        put(d, "sys/class/input/event3/device/capabilities/key", bits({28, 30, 44, 57}));
        QCOMPARE(TabletInfo(d.path()).keyboardAttached(), std::optional<bool>(true));   // no connector file: the device counts
        put(d, "sys/pogo/status/pogo_connected", "0");
        QCOMPARE(TabletInfo(d.path()).keyboardAttached(), std::optional<bool>(false));
        put(d, "sys/pogo/status/pogo_connected", "1");
        QCOMPARE(TabletInfo(d.path()).keyboardAttached(), std::optional<bool>(true));
    }
    void aPowerButtonIsNoKeyboard() {
        QTemporaryDir d;
        put(d, "sys/class/input/event0/device/capabilities/key", bits({116}));
        QCOMPARE(TabletInfo(d.path()).keyboardAttached(), std::optional<bool>(false));
    }
    void coverPrefersTheLidSwitch() {
        QTemporaryDir d;
        put(d, "sys/class/input/event0/device/capabilities/sw", bits({}));
        put(d, "sys/class/input/event1/device/capabilities/sw", bits({TabletInfo::kMachineCover}));
        QCOMPARE(TabletInfo(d.path()).cover().event, QString("event1"));
        put(d, "sys/class/input/event2/device/capabilities/sw", bits({TabletInfo::kLid}));
        QCOMPARE(TabletInfo(d.path()).cover().event, QString("event2"));
        QCOMPARE(TabletInfo(d.path()).cover().code, int(TabletInfo::kLid));
    }
};
QTEST_GUILESS_MAIN(TabletInfoTest)
#include "tabletinfo_test.moc"
