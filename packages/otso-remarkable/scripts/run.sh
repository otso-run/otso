#!/bin/sh
# Starts Otso on a reMarkable 2. The tablet's own interface (xochitl) stops while Otso is open,
# because only one app can draw on the screen, and starts again when Otso quits or crashes.
# Run it over SSH: ssh root@10.11.99.1 /home/root/otso/run.sh
# It detaches, so the SSH session can close while Otso stays open.
DIR=$(cd "$(dirname "$0")" && pwd)
if [ "$1" != "--attached" ]; then
    setsid "$0" --attached </dev/null >/dev/null 2>&1 &
    echo "Otso is starting on the tablet. Alt+Q reloads it; Alt+Shift+Q returns to reMarkable."
    exit 0
fi
LOG="$DIR/stdout.log"
[ -f "$LOG" ] && [ "$(wc -c <"$LOG")" -gt 1000000 ] && mv "$LOG" "$LOG.1"
systemctl stop xochitl
trap 'systemctl start xochitl' EXIT
trap 'exit 1' HUP INT TERM
export QT_QPA_EVDEV_TOUCHSCREEN_PARAMETERS=rotate=180:invertx
export QT_QUICK_BACKEND=epaper
# A held key repeats after 300 ms, every 40 ms (Qt's default is 400 and 80); Otso merges repeats
# that come faster than the screen can draw, so a held arrow moves further per redraw.
export QT_QPA_EVDEV_KEYBOARD_PARAMETERS=repeat-delay=300:repeat-rate=40
export OTSO_TABLET=1
# Started by the power-button launcher (a systemd service), HOME isn't set, and Otso would keep its
# data in /.local on the system partition: a blank store that an OS update wipes. Always use /home/root.
export HOME="${HOME:-/home/root}"
cd "$HOME"
# Alt+Q exits with 75: start Otso again through this script, so a newly installed build and any
# change to this script both take effect (exec keeps xochitl stopped). Alt+Shift+Q exits with 0.
"$DIR/otso" -platform epaper >>"$LOG" 2>&1
if [ $? -eq 75 ]; then
    trap - EXIT
    exec "$DIR/run.sh" --attached
fi
