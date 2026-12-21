#!/usr/bin/env bash
# Writes appcast.xml, the Sparkle update feed for Macs still on Cloudy 3.0.x (the SwiftUI app): the Mac zip of this
# release (since 3.1 the Tauri app, which then updates through latest.json), signed with the update key.
#   UPDATE_SIGNING_KEY=<Ed25519 private key, PEM> scripts/appcast.sh <zip> <desktop-X.Y.Z tag> <Cloudy.app> <out.xml>
# Run by .github/workflows/desktop.yml (job `mac`). The feed is uploaded to the GitHub release; the installed apps
# read releases/latest/download/appcast.xml (SUFeedURL of the 3.0.x app) and download the zip from
# releases/download/<tag>/<zip>, the enclosure URL written here.
# The key is the project's one update key (UPDATE_SIGNING_KEY, a secret of the desktop-release environment; local copy
# Keys/UPDATE_SIGNING_KEY.pem), the same one that signs latest.json's packages for Windows and Linux. Sparkle wants it
# as the base64 of the raw 32-byte seed, so it is converted here and passed on stdin: it is never written to disk.
# Refuses to write a feed the app would reject: the key must match SUPublicEDKey in <Cloudy.app>'s Info.plist.
# APPCAST_TEST_KEY=1 (CI checks outside a release, with a throwaway key): the feed is made for a copy of the zip whose
# app carries the test key, so the whole signing path still runs.
# Adapted from RemoteSSH's scripts/appcast.sh.
set -euo pipefail

ZIP=${1:?usage: appcast.sh <zip> <tag> <Cloudy.app> <out.xml>}
TAG=${2:?usage: appcast.sh <zip> <tag> <Cloudy.app> <out.xml>}
APP=${3:?usage: appcast.sh <zip> <tag> <Cloudy.app> <out.xml>}
OUT=${4:?usage: appcast.sh <zip> <tag> <Cloudy.app> <out.xml>}
: "${UPDATE_SIGNING_KEY:?Set UPDATE_SIGNING_KEY to the Ed25519 private key (PEM)}"
case "$TAG" in desktop-[0-9]*.[0-9]*.[0-9]*) ;; *) echo "appcast.sh: $TAG is not a desktop-X.Y.Z tag" >&2; exit 2 ;; esac
REPO=${GITHUB_REPOSITORY:-Fahed-Alhammadi/Cloudy}
here="$(cd "$(dirname "$0")" && pwd)"
# Sparkle's command line tools: SPARKLE_BIN (desktop.yml downloads the pinned release), else the Swift package that
# the old SwiftUI build (desktop/macos/build.sh) resolved into build/.
TOOLS=${SPARKLE_BIN:-$(dirname "$(find "$here/../desktop/macos/build" -path '*/artifacts/*' -name generate_appcast -type f -print -quit 2>/dev/null || echo /missing/x)")}
[ -x "$TOOLS/generate_appcast" ] && [ -x "$TOOLS/sign_update" ] ||
  { echo "::error::Sparkle's tools are missing ($TOOLS): run desktop/macos/build.sh first" >&2; exit 1; }

sparkle_key() {  # private (seed) or public half of the key, in Sparkle's form
  node -e '
    const { createPrivateKey, createPublicKey } = require("node:crypto");
    const key = createPrivateKey(process.env.UPDATE_SIGNING_KEY);
    const der = process.argv[1] === "public"
      ? createPublicKey(key).export({ type: "spki", format: "der" })
      : key.export({ type: "pkcs8", format: "der" });
    console.log(der.subarray(-32).toString("base64"));' "$1"
}

FEED=$(mktemp -d)
trap 'rm -rf "$FEED"' EXIT
EXPECTED=$(/usr/libexec/PlistBuddy -c 'Print :SUPublicEDKey' "$APP/Contents/Info.plist")
if [ "$(sparkle_key public)" = "$EXPECTED" ]; then
  cp "$ZIP" "$FEED/"
elif [ "${APPCAST_TEST_KEY:-}" = 1 ]; then
  # generate_appcast signs nothing for an app whose SUPublicEDKey is another key: the check runs on a copy of the zip
  # whose app carries the test key (re-signed ad hoc). That feed and copy are only a check, never published.
  echo "appcast.sh: test key (not SUPublicEDKey): the feed is written for a copy, only as a check"
  ditto -x -k "$ZIP" "$FEED/app"
  copy="$FEED/app/$(basename "$APP")"
  /usr/libexec/PlistBuddy -c "Set :SUPublicEDKey $(sparkle_key public)" "$copy/Contents/Info.plist"
  codesign --force --sign - --preserve-metadata=entitlements "$copy"
  ditto -c -k --sequesterRsrc --keepParent "$copy" "$FEED/$(basename "$ZIP")"
  rm -rf "$FEED/app"
  ZIP="$FEED/$(basename "$ZIP")"
else
  echo "::error::UPDATE_SIGNING_KEY does not match SUPublicEDKey in the app" >&2; exit 1
fi
sparkle_key private | "$TOOLS/generate_appcast" --ed-key-file - \
  --download-url-prefix "https://github.com/$REPO/releases/download/$TAG/" \
  --link "https://fahed-alhammadi.github.io/Cloudy/" \
  --full-release-notes-url "https://github.com/$REPO/releases/tag/$TAG" \
  -o "$OUT" "$FEED"

# The enclosure must be this release's zip, and the download must carry a signature that the key accepts.
URL="https://github.com/$REPO/releases/download/$TAG/$(basename "$ZIP")"
grep -qF "url=\"$URL\"" "$OUT" || { cat "$OUT"; echo "::error::appcast.xml does not point at $URL" >&2; exit 1; }
SIGNATURE=$(sed -n 's/.*sparkle:edSignature="\([^"]*\)".*/\1/p' "$OUT" | head -1)
[ -n "$SIGNATURE" ] || { echo "::error::appcast.xml has no signature" >&2; exit 1; }
sparkle_key private | "$TOOLS/sign_update" --ed-key-file - --verify "$ZIP" "$SIGNATURE"
echo "Wrote $OUT for $TAG"
