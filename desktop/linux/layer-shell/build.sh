#!/bin/sh
# Builds GTK's layer-shell library into linux/layer-shell/build/<arch>/libgtk-layer-shell.so.0 (arch: x64, arm64) from its
# released source, inside Ubuntu 24.04 like the packages. Cloudy opens it at run time to put the tray panel beside the icon
# on Wayland (app/src-tauri/src/layer.rs). It ships inside the packages: as a requirement of the .deb it would make the
# update of an installed Cloudy fail. Own build because distributions carry older versions: with 0.8.2 (Ubuntu 24.04) a
# tooltip that appears just after the panel closed crashes the app. License: legal/gtk-layer-shell-LICENSE.txt.
# Needs Docker. A new version: change both lines below and test on KDE with GTK 3.24.41 and the newest.
#   linux/layer-shell/build.sh [x64] [arm64]      (default: both)
set -eu
version=0.10.1
sha256=88c3a3e0a5300532f3d368d5df64838a87f1fb85273f22d41df0a6b8d0ec59c6
here=$(cd "$(dirname "$0")" && pwd)
[ $# -gt 0 ] || set -- x64 arm64
for arch in "$@"; do
  case $arch in x64) platform=linux/amd64 ;; arm64) platform=linux/arm64 ;; *) echo "unknown arch $arch" >&2; exit 2 ;; esac
  out="$here/build/$arch"
  if [ "$(cat "$out/version" 2>/dev/null)" = "$version" ]; then echo "layer-shell/$arch: $version already built"; continue; fi
  mkdir -p "$out"
  docker run --rm --platform "$platform" -e VERSION="$version" -e SHA256="$sha256" -v "$out:/out" ubuntu:24.04 sh -ec '
    apt-get update -qq >/dev/null
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends ca-certificates curl gcc libc6-dev \
      meson ninja-build pkg-config python3 libgtk-3-dev libwayland-dev wayland-protocols >/dev/null
    cd /tmp
    curl -fsSL -o src.tar.gz "https://github.com/wmww/gtk-layer-shell/archive/refs/tags/v$VERSION.tar.gz"
    echo "$SHA256  src.tar.gz" | sha256sum -c -
    tar -xzf src.tar.gz
    meson setup b "gtk-layer-shell-$VERSION" --buildtype=release -Dexamples=false -Ddocs=false -Dtests=false \
      -Dintrospection=false -Dvapi=false >/dev/null
    ninja -C b >/dev/null
    strip -o /out/libgtk-layer-shell.so.0 "$(readlink -f b/src/libgtk-layer-shell.so.0 || true)"
    echo "$VERSION" > /out/version
    chown "$(stat -c %u:%g /out)" /out/*'
  echo "layer-shell/$arch: $out/libgtk-layer-shell.so.0 ($version)"
done
