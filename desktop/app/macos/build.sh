#!/usr/bin/env bash
# Builds Cloudy for macOS: the Tauri app (desktop/app/src-tauri) with the Finder extension inside, signed.
#   app/macos/build.sh                 this Mac's architecture, signed ad hoc
#   app/macos/build.sh universal       Apple chips and Intel in one app (releases)
# SIGN_IDENTITY="Developer ID Application: …" signs for notarization (else ad hoc).
# CLOUDY_IDENTIFIER=io.cloudy.desktop.bridgetest builds a test copy ("Cloudy Test") with its own identifier, so it
# never shares the installed Cloudy's Keychain items, login item, Finder extension or data folder (src/mac.rs). Only
# with it, for update tests: CLOUDY_VERSION=X.Y.Z gives the test copy another version, and CLOUDY_UPDATE_FEED (a
# latest.json address, http allowed) with CLOUDY_UPDATE_PUBKEY (a Tauri updater public key) points its updater at a
# test feed signed with a throwaway key.
# The app lands in desktop/app/macos/build/Cloudy.app (or "Cloudy Test.app"). Needs Xcode, xcodegen, Node, Rust
# (both Apple targets for universal).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop="$(cd "$here/../.." && pwd)"
out="$here/build"
version="$(sed -n 's/^version = "\(.*\)"/\1/p' "$desktop/Cargo.toml" | head -1)"
identifier="${CLOUDY_IDENTIFIER:-io.cloudy.desktop}"
name=Cloudy
[ "$identifier" != io.cloudy.desktop ] && name="Cloudy Test"
universal=no
[ "${1:-}" = universal ] && universal=yes

rm -rf "$out" && mkdir -p "$out"

# 1. The app. No updater files from the bundler: the app changes after bundling (the extension, the signature), so
#    the release workflow packs and signs the finished app itself.
conf="$out/build-config.json"
if [ "$identifier" = io.cloudy.desktop ]; then
  [ -z "${CLOUDY_VERSION:-}${CLOUDY_UPDATE_FEED:-}${CLOUDY_UPDATE_PUBKEY:-}" ] ||
    { echo "build.sh: CLOUDY_VERSION and CLOUDY_UPDATE_* are only for test copies (CLOUDY_IDENTIFIER)" >&2; exit 2; }
  printf '{"bundle":{"createUpdaterArtifacts":false}}' > "$conf"
else
  version="${CLOUDY_VERSION:-$version}"
  updater=
  if [ -n "${CLOUDY_UPDATE_FEED:-}" ]; then
    : "${CLOUDY_UPDATE_PUBKEY:?build.sh: CLOUDY_UPDATE_FEED needs CLOUDY_UPDATE_PUBKEY}"
    updater=$(printf ',"plugins":{"updater":{"pubkey":"%s","endpoints":["%s"],"dangerousInsecureTransportProtocol":true}}' \
      "$CLOUDY_UPDATE_PUBKEY" "$CLOUDY_UPDATE_FEED")
  fi
  printf '{"identifier":"%s","productName":"%s","version":"%s","bundle":{"createUpdaterArtifacts":false}%s}' \
    "$identifier" "$name" "$version" "$updater" > "$conf"
fi
node "$desktop/app/scripts/notices.mjs"
target=()
[ "$universal" = yes ] && target=(--target universal-apple-darwin)
(cd "$desktop/app" && npx tauri build --ci --bundles app ${target[@]+"${target[@]}"} --config "$conf")
if [ "$universal" = yes ]; then
  built="$desktop/target/universal-apple-darwin/release/bundle/macos/$name.app"
else
  built="$desktop/target/release/bundle/macos/$name.app"
fi
[ -d "$built" ] || { echo "build.sh: $built was not made" >&2; exit 1; }
ditto "$built" "$out/$name.app"
app="$out/$name.app"

# 2. The Finder extension, with the app's identifier + ".finder".
arch=()
[ "$universal" = yes ] && arch=(ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO)
(cd "$here" && xcodegen generate --quiet)
xcodebuild build -project "$here/CloudyFinder.xcodeproj" -scheme CloudyFinder -configuration Release \
  -destination "generic/platform=macOS" -derivedDataPath "$out/DerivedData" \
  PRODUCT_BUNDLE_IDENTIFIER="$identifier.finder" MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$version" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual ${arch[@]+"${arch[@]}"} -quiet
mkdir -p "$app/Contents/PlugIns"
ditto "$out/DerivedData/Build/Products/Release/CloudyFinder.appex" "$app/Contents/PlugIns/CloudyFinder.appex"

# 3. Signed inside out.
"$here/sign.sh" "${SIGN_IDENTITY:--}" "$app"
echo "built $app ($version, $identifier)"
