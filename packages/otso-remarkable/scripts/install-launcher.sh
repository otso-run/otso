#!/bin/sh
# Installs the power-button launcher on a reMarkable 2: press the power button three times
# quickly to open Otso. One press still sleeps and wakes the tablet as usual.
#   scripts/install-launcher.sh path/to/otso-tripletap [root@10.11.99.1]
#   scripts/install-launcher.sh --remove [root@10.11.99.1]
# The service file lives on the system partition, which a reMarkable software update replaces:
# run this again after an update. Otso itself and its data in /home/root are kept.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
if [ "$1" = "--remove" ]; then
    HOST=${2:-root@10.11.99.1}
    ssh "$HOST" 'systemctl disable --now otso-tripletap 2>/dev/null; rm -f /etc/systemd/system/otso-tripletap.service; systemctl daemon-reload'
    echo "Removed the power-button launcher from $HOST."
    exit 0
fi
BIN=$1
[ -f "$BIN" ] || { echo "usage: $0 path/to/otso-tripletap [root@host] | --remove [root@host]"; exit 1; }
HOST=${2:-root@10.11.99.1}
ssh "$HOST" 'mkdir -p /home/root/otso'
scp -O "$BIN" "$HOST:/home/root/otso/otso-tripletap.new"
scp -O "$HERE/otso-tripletap.service" "$HOST:/etc/systemd/system/otso-tripletap.service"
ssh "$HOST" 'cd /home/root/otso && chmod +x otso-tripletap.new && mv otso-tripletap.new otso-tripletap && systemctl daemon-reload && systemctl enable otso-tripletap && systemctl restart otso-tripletap && systemctl --no-pager status otso-tripletap | head -n 5'
echo "Press the power button three times quickly to open Otso."
