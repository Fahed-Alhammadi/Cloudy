#!/bin/sh
# Debian package postrm (Tauri): Cloudy's Dolphin plugin is removed (an upgrade's postinst puts it back).
rm -f /usr/lib/x86_64-linux-gnu/qt6/plugins/kf6/overlayicon/cloudyoverlay.so /usr/lib/aarch64-linux-gnu/qt6/plugins/kf6/overlayicon/cloudyoverlay.so
exit 0
