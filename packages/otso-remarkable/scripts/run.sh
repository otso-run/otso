#!/bin/sh
# Starts Otso on a reMarkable 2. The tablet's own interface (xochitl) stops while Otso is open,
# because only one app can draw on the screen, and starts again when Otso quits or crashes.
# Run it over SSH: ssh root@10.11.99.1 /home/root/otso/run.sh
# It detaches, so the SSH session can close while Otso stays open.
DIR=$(cd "$(dirname "$0")" && pwd)
if [ "$1" != "--attached" ]; then
    setsid "$0" --attached </dev/null >/dev/null 2>&1 &
    echo "Otso is starting on the tablet. Quit it with the Quit button or Ctrl+Q."
    exit 0
fi
LOG="$DIR/stdout.log"
[ -f "$LOG" ] && [ "$(wc -c <"$LOG")" -gt 1000000 ] && mv "$LOG" "$LOG.1"
systemctl stop xochitl
trap 'systemctl start xochitl' EXIT
trap 'exit 1' HUP INT TERM
export QT_QPA_EVDEV_TOUCHSCREEN_PARAMETERS=rotate=180:invertx
export QT_QUICK_BACKEND=epaper
export OTSO_TABLET=1
"$DIR/otso" -platform epaper >>"$LOG" 2>&1
