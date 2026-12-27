#!/bin/sh
# Fetches GTK's layer-shell library into linux/layer-shell/build/<arch>/libgtk-layer-shell.so.0 (arch: x64, arm64), from
# Ubuntu 24.04's package, whose signature apt checks. Cloudy opens it at run time to put the tray panel beside the icon on
# Wayland (app/src-tauri/src/layer.rs) when the system has none. It ships inside the packages: as a requirement of the
# .deb it would make the update of an installed Cloudy fail. License: legal/gtk-layer-shell-LICENSE.txt. Needs Docker.
#   linux/layer-shell/get.sh [x64] [arm64]      (default: both)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ $# -gt 0 ] || set -- x64 arm64
for arch in "$@"; do
  case $arch in x64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; *) echo "unknown arch $arch" >&2; exit 2 ;; esac
  out="$here/build/$arch"
  if [ -f "$out/libgtk-layer-shell.so.0" ]; then echo "layer-shell/$arch: already there"; continue; fi
  mkdir -p "$out"
  docker run --rm --platform "$platform" -v "$out:/out" ubuntu:24.04 sh -ec '
    apt-get update -qq >/dev/null
    cd /tmp && apt-get download -qq libgtk-layer-shell0 >/dev/null
    dpkg-deb -x libgtk-layer-shell0_*.deb x
    cp -L x/usr/lib/*/libgtk-layer-shell.so.0 /out/
    chown "$(stat -c %u:%g /out)" /out/libgtk-layer-shell.so.0'
  echo "layer-shell/$arch: $out/libgtk-layer-shell.so.0"
done
