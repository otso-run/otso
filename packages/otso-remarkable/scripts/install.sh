#!/bin/sh
# Copies a build of Otso to a reMarkable 2 over USB (or another address) and, with --run, starts it.
#   scripts/install.sh path/to/otso [--run] [root@10.11.99.1]
# Needs SSH key sign-in to the tablet already set up; this script never asks for a password.
set -e
BIN=$1; shift
[ -f "$BIN" ] || { echo "usage: $0 path/to/otso [--run] [root@host]"; exit 1; }
RUN=no
[ "$1" = "--run" ] && { RUN=yes; shift; }
HOST=${1:-root@10.11.99.1}
HERE=$(cd "$(dirname "$0")" && pwd)
ssh "$HOST" 'mkdir -p /home/root/otso'
# Replace the binary only after the copy finishes, so a running Otso isn't cut off mid-copy.
scp -O "$BIN" "$HOST:/home/root/otso/otso.new"
# run.sh goes in under another name and is renamed: a running copy reads its script as it goes.
scp -O "$HERE/run.sh" "$HOST:/home/root/otso/run.sh.new"
ssh "$HOST" 'cd /home/root/otso && chmod +x otso.new run.sh.new && mv otso.new otso && mv run.sh.new run.sh'
echo "Installed in /home/root/otso on $HOST."
[ "$RUN" = yes ] && ssh "$HOST" /home/root/otso/run.sh
exit 0
