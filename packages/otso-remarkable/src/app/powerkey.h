#pragma once
#include <QElapsedTimer>
#include <QObject>
#include <QTimer>
#include <qqml.h>

class QSocketNotifier;

// The power button while Otso is open. The reMarkable interface normally handles it, but it is
// stopped while Otso runs, so Otso does the same: one press sleeps, holding it turns the tablet off.
// It reads the power key's input device without grabbing it, so other listeners still see presses.
class PowerKey : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(bool available READ available CONSTANT)
public:
    explicit PowerKey(QObject *parent = nullptr);
    bool available() const { return m_fd >= 0; }
    // Puts the tablet to sleep, or turns it off; the screen should already show what's happening.
    Q_INVOKABLE void suspend();
    Q_INVOKABLE void powerOff();
signals:
    void pressed();          // every press, including the one that wakes the tablet
    void sleepRequested();   // a single short press
    void powerOffRequested();// held for two seconds
    void resumed();          // the tablet woke up after suspend()
private:
    void read();
    int m_fd = -1;
    QSocketNotifier *m_notifier = nullptr;
    QTimer m_single, m_hold, m_resumeCheck;
    QElapsedTimer m_clock;
    qint64 m_lastTick = 0;
    int m_presses = 0;
    bool m_held = false;
};
