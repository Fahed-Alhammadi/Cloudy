#!/bin/sh
# Debian package postinst (Tauri): Cloudy's Dolphin plugin (sync badges, KDE Plasma 6) into Qt 6's plugin folder
# (Debian/Ubuntu layout), when Qt 6 is there. The plugin only shows something while Cloudy runs with badges on (its
# emblems are in the user's icons, put there by the app). Same step as desktop/linux/deb/after-install.sh did for the
# Electron package; the plugin now sits in Tauri's resource folder /usr/lib/Cloudy.
case "$(dpkg --print-architecture 2>/dev/null)" in
  amd64) CLOUDY_MULTIARCH=x86_64-linux-gnu ;;
  arm64) CLOUDY_MULTIARCH=aarch64-linux-gnu ;;
  *) CLOUDY_MULTIARCH= ;;
esac
CLOUDY_DOLPHIN='/usr/lib/Cloudy/linux/dolphin/cloudyoverlay.so'
if [ -n "$CLOUDY_MULTIARCH" ] && [ -d "/usr/lib/$CLOUDY_MULTIARCH/qt6/plugins" ] && [ -f "$CLOUDY_DOLPHIN" ]; then
  mkdir -p "/usr/lib/$CLOUDY_MULTIARCH/qt6/plugins/kf6/overlayicon"
  cp -f "$CLOUDY_DOLPHIN" "/usr/lib/$CLOUDY_MULTIARCH/qt6/plugins/kf6/overlayicon/cloudyoverlay.so" || true
fi
exit 0
