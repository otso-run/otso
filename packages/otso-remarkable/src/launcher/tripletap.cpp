// otso-tripletap: starts Otso when the power button is pressed three times quickly.
//
// It only listens: the tablet still sees every press, so one press sleeps and wakes as usual.
// Three presses within 1.5 seconds start /home/root/otso/run.sh, which stops the reMarkable
// interface while Otso is open and brings it back when Otso quits. Runs as a systemd service.
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <dirent.h>
#include <fcntl.h>
#include <linux/input.h>
#include <string>
#include <sys/ioctl.h>
#include <unistd.h>
#include <vector>

static bool hasPowerKey(int fd) {
    unsigned long bits[(KEY_MAX + 8 * sizeof(long)) / (8 * sizeof(long))] = {};
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(bits)), bits) < 0) return false;
    const size_t per = 8 * sizeof(long);
    return (bits[KEY_POWER / per] >> (KEY_POWER % per)) & 1UL;
}

// The input device that has a power key (on the reMarkable 2, snvs-powerkey).
static int openPowerKey(std::string &name) {
    DIR *dir = opendir("/dev/input");
    if (!dir) return -1;
    int found = -1;
    while (dirent *e = readdir(dir)) {
        if (strncmp(e->d_name, "event", 5) != 0) continue;
        const std::string path = std::string("/dev/input/") + e->d_name;
        const int fd = open(path.c_str(), O_RDONLY);
        if (fd < 0) continue;
        if (hasPowerKey(fd)) {
            char buf[256] = {};
            ioctl(fd, EVIOCGNAME(sizeof(buf) - 1), buf);
            name = path + " (" + buf + ")";
            found = fd;
            break;
        }
        close(fd);
    }
    closedir(dir);
    return found;
}

static double now() {
    timespec t{};
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

static bool otsoRunning() {
    return system("pidof otso >/dev/null 2>&1") == 0;
}

int main(int argc, char **argv) {
    const char *run = argc > 1 ? argv[1] : "/home/root/otso/run.sh";
    const double window = 1.5;
    std::string name;
    int fd = -1;
    while ((fd = openPowerKey(name)) < 0) sleep(5); // the device appears early in boot, but be patient
    fprintf(stderr, "otso-tripletap: listening on %s; three presses start %s\n", name.c_str(), run);
    std::vector<double> presses;
    input_event ev{};
    for (;;) {
        const ssize_t n = read(fd, &ev, sizeof ev);
        if (n < 0 && errno == EINTR) continue;
        if (n != sizeof ev) { close(fd); while ((fd = openPowerKey(name)) < 0) sleep(5); continue; }
        if (ev.type != EV_KEY || ev.code != KEY_POWER || ev.value != 1) continue;
        const double t = now();
        presses.push_back(t);
        while (!presses.empty() && t - presses.front() > window) presses.erase(presses.begin());
        if (presses.size() < 3) continue;
        presses.clear();
        if (otsoRunning()) continue;
        fprintf(stderr, "otso-tripletap: starting Otso\n");
        if (system(run) != 0) fprintf(stderr, "otso-tripletap: %s failed\n", run);
    }
}
