#pragma once
#include "tabletinfo.h"
#include <QObject>
#include <QTimer>
#include <qqml.h>

class QSocketNotifier;

// The tablet itself: its battery, whether the keyboard is attached, and whether the cover is closed.
// Each value changes only when it really does, so nothing redraws on the e-ink in between.
// On a computer there is a keyboard, no battery and no cover; OTSO_KEYBOARD=off and OTSO_BATTERY=62
// (or 62+ for charging) stand in for the tablet's, for screenshots.
class Tablet : public QObject {
    Q_OBJECT
    QML_ANONYMOUS
    Q_PROPERTY(int battery READ battery NOTIFY batteryChanged)      // percent, or -1 when unknown
    Q_PROPERTY(bool charging READ charging NOTIFY batteryChanged)
    Q_PROPERTY(bool plugged READ plugged NOTIFY batteryChanged)     // charging, or full and still on its cable
    Q_PROPERTY(bool keyboard READ keyboard NOTIFY keyboardChanged)
    Q_PROPERTY(bool hasCover READ hasCover CONSTANT)   // whether it can tell: a reMarkable 2 with OS 3.30 has no cover switch
    Q_PROPERTY(bool coverClosed READ coverClosed NOTIFY coverChanged)
public:
    // `keyboardBefore`: whether the keyboard was attached when Otso last ran. After a sleep it takes a
    // moment to come back, and the screen shouldn't turn for that.
    Tablet(bool onTablet, bool keyboardBefore, QObject *parent = nullptr);
    ~Tablet() override;
    int battery() const { return m_battery.percent; }
    bool charging() const { return m_battery.charging; }
    bool plugged() const { return m_battery.plugged; }
    bool keyboard() const { return m_keyboard; }
    bool hasCover() const { return m_coverFd >= 0; }
    bool coverClosed() const { return m_coverClosed; }
    // Before sleeping: opening the cover should wake the tablet, and the keyboard dropping out as it
    // goes to sleep doesn't count as detached.
    Q_INVOKABLE void prepareSleep();
signals:
    void batteryChanged();
    void keyboardChanged();
    void coverChanged();
    void logged(const QString &line);
private:
    void readBattery();
    void readKeyboard();
    void openCover();
    void readCover();
    TabletInfo m_info;
    TabletInfo::Battery m_battery;
    TabletInfo::Cover m_cover;
    QTimer m_batteryPoll, m_keyboardPoll, m_coverSettle;
    QSocketNotifier *m_coverNotifier = nullptr;
    int m_coverFd = -1, m_missing = 0;
    bool m_keyboard = true, m_coverClosed = false, m_coverNow = false;
};
