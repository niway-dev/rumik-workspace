#!/usr/bin/env bash
# Installs the built .deb, opens it and the AppImage on a virtual display, and checks that each
# stays open. Needs sudo, xvfb and dbus; meant for CI.
set -euo pipefail

cd "$(dirname "$0")/../src-tauri/target/release/bundle"

stays_open() {
  local code=0
  timeout 20 dbus-run-session -- xvfb-run -a "$@" || code=$?
  # `timeout` answers 124 when it had to stop the app.
  if [ "$code" -ne 124 ]; then
    echo "::error::$1 closed on its own with exit code $code"
    return 1
  fi
  echo "$1 was open after 20 seconds"
}

sudo apt-get install -y ./deb/*.deb
stays_open desktop-tauri
APPIMAGE_EXTRACT_AND_RUN=1 stays_open ./appimage/*.AppImage
