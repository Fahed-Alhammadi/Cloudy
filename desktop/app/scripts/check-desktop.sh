#!/usr/bin/env bash
# Runs a command in a small Linux desktop of its own: a virtual display, a session bus and an unlocked keyring
# (check-package.mjs in .github/workflows/desktop.yml). Needs xvfb, xauth, dbus-daemon and gnome-keyring.
#   desktop/app/scripts/check-desktop.sh COMMAND…
set -euo pipefail
exec xvfb-run -a -s '-screen 0 1280x800x24' dbus-run-session -- bash -c '
  set -euo pipefail
  printf check-keyring | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  "$@"' check-desktop "$@"
