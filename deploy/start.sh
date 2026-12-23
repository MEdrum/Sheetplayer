#!/bin/sh
set -eu

. /usr/local/lib/sheetplayer/deployment-time.sh

export DISPLAY=:99
Xvfb "$DISPLAY" -screen 0 640x480x24 -nolisten tcp &
display_pid=$!
attempts=0
while [ ! -S /tmp/.X11-unix/X99 ]; do
  kill -0 "$display_pid"
  attempts=$((attempts + 1))
  if [ "$attempts" -ge 30 ]; then
    echo "The headless MuseScore display could not start." >&2
    exit 1
  fi
  sleep .1
done

exec "$@"
