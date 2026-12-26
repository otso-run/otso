#include "tablet.h"
#include <QFile>
#include <QSocketNotifier>
#include <fcntl.h>
#include <linux/input.h>
#include <sys/ioctl.h>
#include <unistd.h>

Tablet::Tablet(bool onTablet, bool keyboardBefore, QObject *parent) : QObject(parent) {
    if (!onTablet) {
        m_keyboard = qEnvironmentVariable("OTSO_KEYBOARD") != "off";
        const QString b = qEnvironmentVariable("OTSO_BATTERY");
        if (!b.isEmpty()) m_battery = {QString(b).remove('+').toInt(), b.endsWith('+'), b.endsWith('+')};
        return;
    }
    m_battery = m_info.battery();
    m_batteryPoll.setInterval(10000);
    connect(&m_batteryPoll, &QTimer::timeout, this, &Tablet::readBattery);
    m_batteryPoll.start();

    m_keyboard = keyboardBefore || m_info.keyboardAttached().value_or(true);
    m_keyboardPoll.setInterval(1500);   // sysfs has no change notices
    connect(&m_keyboardPoll, &QTimer::timeout, this, &Tablet::readKeyboard);
    m_keyboardPoll.start();

    m_coverSettle.setSingleShot(true);
    m_coverSettle.setInterval(400);     // a cover brushing past its magnet isn't closed
    connect(&m_coverSettle, &QTimer::timeout, this, [this] {
        if (m_coverNow == m_coverClosed) return;
        m_coverClosed = m_coverNow;
        emit coverChanged();
    });
    openCover();
}

Tablet::~Tablet() { if (m_coverFd >= 0) ::close(m_coverFd); }

void Tablet::readBattery() {
    const auto b = m_info.battery();
    if (b.percent == m_battery.percent && b.charging == m_battery.charging && b.plugged == m_battery.plugged) return;
    m_battery = b;
    emit batteryChanged();
}

void Tablet::readKeyboard() {
    const auto on = m_info.keyboardAttached();
    if (!on) return;
    m_missing = *on ? 0 : m_missing + 1;
    const bool now = *on || (m_keyboard && m_missing < 2);   // attached at once, detached once it stays away
    if (now == m_keyboard) return;
    m_keyboard = now;
    emit logged(now ? "keyboard: attached" : "keyboard: detached");
    emit keyboardChanged();
}

void Tablet::openCover() {
    m_cover = m_info.cover();
    if (m_cover.event.isEmpty()) return;
    m_coverFd = ::open(QFile::encodeName("/dev/input/" + m_cover.event).constData(), O_RDONLY | O_NONBLOCK);
    if (m_coverFd < 0) return;
    unsigned long state[1] = {};
    if (ioctl(m_coverFd, EVIOCGSW(sizeof state), state) >= 0) m_coverNow = m_coverClosed = (state[0] >> m_cover.code) & 1UL;
    m_coverNotifier = new QSocketNotifier(m_coverFd, QSocketNotifier::Read, this);
    connect(m_coverNotifier, &QSocketNotifier::activated, this, &Tablet::readCover);
}

void Tablet::readCover() {
    input_event ev{};
    ssize_t n = 0;
    while ((n = ::read(m_coverFd, &ev, sizeof ev)) == ssize_t(sizeof ev)) {
        if (ev.type != EV_SW) continue;
        emit logged(QString("cover: switch %1 is %2").arg(ev.code).arg(ev.value));
        if (ev.code != m_cover.code) continue;
        m_coverNow = ev.value;
        m_coverSettle.start();
    }
    if (n < 0 && errno != EAGAIN && errno != EINTR) m_coverNotifier->setEnabled(false);   // the device is gone
}

void Tablet::prepareSleep() {
    m_keyboardPoll.stop();
    if (m_cover.event.isEmpty()) return;
    // The kernel's own switch for "this device may wake the tablet"; it goes back to its default on restart.
    QFile f("/sys/class/input/" + m_cover.event + "/device/device/power/wakeup");
    if (!f.open(QIODevice::ReadWrite)) { emit logged("cover: no wake setting"); return; }
    if (f.readAll().trimmed() == "enabled") return;
    f.seek(0);
    emit logged(f.write("enabled") > 0 && f.flush() ? "cover: may wake the tablet now" : "cover: can't wake the tablet");
}
