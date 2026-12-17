#!/usr/bin/env bash
# Builds Cloudy for macOS (the SwiftUI app on the Rust core, with its Finder extension).
#   macos/build.sh             Debug (io.cloudy.desktop.dev, own data folder, no updater), signed ad hoc
#   macos/build.sh release     Release (io.cloudy.desktop), universal, signed ad hoc unless SIGN_IDENTITY is set
# Steps: the core (../core-ffi/build-swift.sh, release core for a Release app), the Xcode project (xcodegen), the
# license texts (legal/notices.sh), then xcodebuild. The app lands in macos/build/<Config>/Cloudy.app.
# Needs Xcode 16+, Rust (both Apple targets), xcodegen and cargo-about.
set -euo pipefail
cd "$(dirname "$0")"
config=Debug
[ "${1:-}" = release ] && config=Release
version="$(sed -n 's/^version = "\(.*\)"/\1/p' ../Cargo.toml | head -1)"
build="${BUILD_NUMBER:-$version}"

if [ "${SKIP_CORE:-}" != 1 ]; then
  if [ "$config" = Release ]; then ../core-ffi/build-swift.sh; else PROFILE=debug ../core-ffi/build-swift.sh; fi
fi
xcodegen generate --quiet
# Resolve packages first so the Sparkle license is on disk for the notices.
xcodebuild -resolvePackageDependencies -project Cloudy.xcodeproj -scheme Cloudy \
  -clonedSourcePackagesDirPath build/SourcePackages -quiet
legal/notices.sh

sign=(CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual)
[ -n "${SIGN_IDENTITY:-}" ] && sign=(CODE_SIGN_IDENTITY="$SIGN_IDENTITY" CODE_SIGN_STYLE=Manual OTHER_CODE_SIGN_FLAGS="--timestamp")
arch=()
[ "$config" = Release ] && arch=(ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO)

xcodebuild build -project Cloudy.xcodeproj -scheme Cloudy -configuration "$config" -destination "generic/platform=macOS" \
  -derivedDataPath build/DerivedData -clonedSourcePackagesDirPath build/SourcePackages \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$build" \
  ${arch[@]+"${arch[@]}"} "${sign[@]}" -quiet
mkdir -p "build/$config"
rm -rf "build/$config/Cloudy.app"
ditto "build/DerivedData/Build/Products/$config/Cloudy.app" "build/$config/Cloudy.app"
echo "built macos/build/$config/Cloudy.app ($version)"
