#!/usr/bin/env bash
# Signs a built Cloudy.app inside out, for notarization (desktop.yml, job `mac`; build.sh):
#   app/macos/sign.sh "Developer ID Application: …" Cloudy.app
#   app/macos/sign.sh - Cloudy.app          # ad hoc (CI checks of the same steps on every change, local test copies)
# Order: the Finder extension with its own entitlements (sandboxed), then the app. Both get the hardened runtime; a
# real identity also gets a secure timestamp (both are required by notarization). Ends with a strict deep check.
set -euo pipefail
identity=${1:?usage: sign.sh <identity|-> <Cloudy.app>}
app=${2:?usage: sign.sh <identity|-> <Cloudy.app>}
here="$(cd "$(dirname "$0")" && pwd)"
[ -d "$app/Contents" ] || { echo "sign.sh: $app is not an app bundle" >&2; exit 1; }

flags=(--force --sign "$identity" --options runtime)
[ "$identity" != - ] && flags+=(--timestamp)
sign() { codesign "${flags[@]}" "$@"; }

for appex in "$app"/Contents/PlugIns/*.appex; do
  [ -e "$appex" ] || continue
  sign --entitlements "$here/Finder/CloudyFinder.entitlements" "$appex"
done
sign --entitlements "$here/Cloudy.entitlements" "$app"

codesign --verify --deep --strict --verbose=2 "$app"
if [ -d "$app/Contents/PlugIns/CloudyFinder.appex" ]; then
  ent=$(codesign -d --entitlements - "$app/Contents/PlugIns/CloudyFinder.appex" 2>/dev/null)
  grep -q app-sandbox <<< "$ent" || { echo "sign.sh: the Finder extension lost its sandbox entitlement" >&2; exit 1; }
fi
echo "signed $app ($identity)"
