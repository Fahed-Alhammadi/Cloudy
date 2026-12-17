#!/usr/bin/env bash
# Builds the Cloudy desktop core for macOS and generates its Swift bindings.
#   core-ffi/build-swift.sh            # release, universal (arm64 + x86_64)
#   PROFILE=debug core-ffi/build-swift.sh
# Needs Xcode and Rust with the aarch64-apple-darwin and x86_64-apple-darwin targets.
# Output (git-ignored), in core-ffi/out/:
#   CloudyCoreFFI.xcframework   universal static library + C header and module map
#   libcloudy_ffi.a             the same library on its own
#   Sources/CloudyCore.swift    the Swift bindings (import CloudyCoreFFI)
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILE="${PROFILE:-release}"
OUT=core-ffi/out
flag=(); [ "$PROFILE" = release ] && flag=(--release)
export MACOSX_DEPLOYMENT_TARGET=14.0

for t in aarch64-apple-darwin x86_64-apple-darwin; do
  rustup target list --installed | grep -qx "$t" || rustup target add "$t"
  cargo build -p cloudy-core-ffi --lib --target "$t" ${flag[@]+"${flag[@]}"}
done

# Bindings come from an unstripped host (debug) build.
cargo build -p cloudy-core-ffi --lib
gen="$(mktemp -d)"
trap 'rm -rf "$gen"' EXIT
cargo run -q -p cloudy-core-ffi --features cli --bin uniffi-bindgen -- \
  generate --library target/debug/libcloudy_ffi.dylib --language swift --out-dir "$gen"

headers="$gen/headers"
rm -rf "$OUT"
mkdir -p "$headers" "$OUT/Sources"
cp "$gen"/*FFI.h "$headers/"
# The framework's module is named after the header (CloudyCoreFFI), which the Swift file imports.
cp "$gen"/*FFI.modulemap "$headers/module.modulemap"
cp "$gen/CloudyCore.swift" "$OUT/Sources/CloudyCore.swift"

lipo -create \
  "target/aarch64-apple-darwin/$PROFILE/libcloudy_ffi.a" \
  "target/x86_64-apple-darwin/$PROFILE/libcloudy_ffi.a" \
  -output "$OUT/libcloudy_ffi.a"

xcodebuild -create-xcframework \
  -library "$OUT/libcloudy_ffi.a" -headers "$headers" \
  -output "$OUT/CloudyCoreFFI.xcframework" >/dev/null
lipo -info "$OUT/libcloudy_ffi.a"
echo "macOS core ready: $OUT/CloudyCoreFFI.xcframework, $OUT/Sources/CloudyCore.swift"
