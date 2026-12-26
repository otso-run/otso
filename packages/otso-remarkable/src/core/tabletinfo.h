#pragma once
#include <QString>
#include <optional>

// What the tablet's hardware says about itself, read from sysfs: the battery, whether the Type Folio is
// attached, and which input device is the cover's magnet switch. `root` is "/" on the tablet; the tests
// point it at a made-up folder.
class TabletInfo {
public:
    explicit TabletInfo(const QString &root = "/") : m_root(root) {}

    struct Battery { int percent = -1; bool charging = false, plugged = false; };   // percent is -1 when there is no battery
    Battery battery() const;

    // The Type Folio's connector, or without that file, any input device with letter keys. Nothing when
    // neither can be read (a computer).
    std::optional<bool> keyboardAttached() const;

    struct Cover { QString event; int code = -1; };   // such as "event3" and SW_LID; empty when there is none
    Cover cover() const;

    // Whether a bit is set in a sysfs capabilities line: hex words, the most significant first, each as
    // wide as the kernel's long.
    static bool hasBit(const QString &capabilities, int bit, int wordBits = 8 * int(sizeof(long)));
    static constexpr int kLid = 0x00, kMachineCover = 0x10;   // SW_LID; SW_MACHINE_COVER (not in the SDK's headers)
private:
    QString read(const QString &path) const;
    QStringList inputs() const;
    QString m_root;
};
