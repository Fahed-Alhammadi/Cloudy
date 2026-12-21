#!/usr/bin/env bash
# Signs a built Cloudy.app inside out, for notarization (the release workflow, desktop.yml job `mac`):
#   macos/sign.sh "Developer ID Application: …" build/Release/Cloudy.app
#   macos/sign.sh - build/Release/Cloudy.app        # ad hoc (CI checks of the same steps on every change)
# Order: Sparkle's helpers (XPC services, Autoupdate, Updater.app), Sparkle.framework, every other framework or
# library in Contents/Frameworks, the Finder extension with its own entitlements (sandboxed), then the app with its
# entitlements. Everything gets the hardened runtime; a real identity also gets a secure timestamp (both are required
# by notarization). Ends with a strict deep verification.
set -euo pipefail
identity=${1:?usage: sign.sh <identity|-> <Cloudy.app>}
app=${2:?usage: sign.sh <identity|-> <Cloudy.app>}
here="$(cd "$(dirname "$0")" && pwd)"
[ -d "$app/Contents" ] || { echo "sign.sh: $app is not an app bundle" >&2; exit 1; }

flags=(--force --sign "$identity" --options runtime)
[ "$identity" != - ] && flags+=(--timestamp)
sign() { codesign "${flags[@]}" "$@"; }

sparkle="$app/Contents/Frameworks/Sparkle.framework"
if [ -d "$sparkle" ]; then
  v="$sparkle/Versions/Current"
  for xpc in "$v"/XPCServices/*.xpc; do
    [ -e "$xpc" ] || continue
    # Sparkle's Downloader service is sandboxed: keep the entitlements it ships with.
    sign --preserve-metadata=entitlements "$xpc"
  done
  if [ -e "$v/Autoupdate" ]; then sign "$v/Autoupdate"; fi
  if [ -e "$v/Updater.app" ]; then sign "$v/Updater.app"; fi
  sign "$sparkle"
fi
for f in "$app"/Contents/Frameworks/*; do
  if [ -e "$f" ] && [ "$f" != "$sparkle" ]; then sign "$f"; fi
done
for appex in "$app"/Contents/PlugIns/*.appex; do
  [ -e "$appex" ] || continue
  sign --entitlements "$here/../app/macos/Finder/CloudyFinder.entitlements" "$appex"
done
sign --entitlements "$here/Cloudy/Cloudy.entitlements" "$app"

codesign --verify --deep --strict --verbose=2 "$app"
ent=$(codesign -d --entitlements - "$app/Contents/PlugIns/CloudyFinder.appex" 2>/dev/null)
grep -q app-sandbox <<< "$ent" || { echo "sign.sh: the Finder extension lost its sandbox entitlement" >&2; exit 1; }
echo "signed $app ($identity)"
