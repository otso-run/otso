#include "powerkey.h"
#include <QDir>
#include <QFile>
#include <QProcess>
#include <QSocketNotifier>
#include <ctime>
#include <fcntl.h>
#include <linux/input.h>
#include <sys/ioctl.h>
#include <unistd.h>

static bool hasPowerKey(int fd) {
    unsigned long bits[(KEY_MAX + 8 * sizeof(long)) / (8 * sizeof(long))] = {};
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(bits)), bits) < 0) return false;
    const size_t per = 8 * sizeof(long);
    return (bits[KEY_POWER / per] >> (KEY_POWER % per)) & 1UL;
}

// How long the tablet has spent asleep since it started: BOOTTIME counts sleep and MONOTONIC doesn't.
static qint64 asleepMs() {
    timespec b{}, m{};
    clock_gettime(CLOCK_BOOTTIME, &b);
    clock_gettime(CLOCK_MONOTONIC, &m);
    return (b.tv_sec - m.tv_sec) * 1000LL + (b.tv_nsec - m.tv_nsec) / 1000000;
}

PowerKey::PowerKey(QObject *parent) : QObject(parent) {
    if (qEnvironmentVariableIsEmpty("OTSO_TABLET")) return; // only on the tablet
    for (const QString &f : QDir("/dev/input").entryList({"event*"}, QDir::System)) {
        const int fd = ::open(QFile::encodeName("/dev/input/" + f).constData(), O_RDONLY | O_NONBLOCK);
        if (fd < 0) continue;
        if (hasPowerKey(fd)) { m_fd = fd; break; }
        ::close(fd);
    }
    if (m_fd < 0) return;
    m_notifier = new QSocketNotifier(m_fd, QSocketNotifier::Read, this);
    connect(m_notifier, &QSocketNotifier::activated, this, &PowerKey::read);

    // A press waits briefly: three quick presses are the launcher's, and are ignored here.
    m_single.setSingleShot(true);
    m_single.setInterval(700);
    connect(&m_single, &QTimer::timeout, this, [this] {
        if (m_presses == 1 && !m_held) emit sleepRequested();
        m_presses = 0;
    });
    m_hold.setSingleShot(true);
    m_hold.setInterval(2000);
    connect(&m_hold, &QTimer::timeout, this, [this] { m_held = true; m_presses = 0; m_single.stop(); emit powerOffRequested(); });

    // After suspend(), more time asleep than before means the tablet slept and has woken, however briefly.
    m_resumeCheck.setInterval(500);
    connect(&m_resumeCheck, &QTimer::timeout, this, [this] {
        if (asleepMs() - m_asleepBefore > 50) { m_resumeCheck.stop(); emit resumed(); }
    });
}

void PowerKey::read() {
    input_event ev{};
    while (::read(m_fd, &ev, sizeof ev) == sizeof ev) {
        if (ev.type != EV_KEY || ev.code != KEY_POWER) continue;
        if (ev.value == 1) {
            emit pressed();
            m_held = false;
            ++m_presses;
            m_hold.start();
            m_single.start();
        } else if (ev.value == 0) {
            m_hold.stop();
        }
    }
}

void PowerKey::suspend() {
    m_asleepBefore = asleepMs();
    m_resumeCheck.start();
    QProcess::startDetached("systemctl", {"suspend"});
}

void PowerKey::powerOff() { QProcess::startDetached("systemctl", {"poweroff"}); }
