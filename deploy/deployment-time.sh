#!/bin/sh

# The writable container layer survives restarts but is replaced on deployment.
deployment_stamp="$HOME/.sheetplayer-deployed-at"
if [ ! -e "$deployment_stamp" ]; then
  (umask 077; date -u '+%Y-%m-%dT%H:%M:%SZ' > "$deployment_stamp")
fi
SHEETPLAYER_DEPLOYED_AT=$(cat "$deployment_stamp")
export SHEETPLAYER_DEPLOYED_AT
