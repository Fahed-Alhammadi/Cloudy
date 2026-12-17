#!/usr/bin/env bash
# Writes build/legal/third-party.txt: Sparkle's license and the licenses of every Rust crate the core links (cargo-about,
# `cargo install cargo-about`). About → Third-party licenses shows it; the build copies it into Contents/Resources/legal.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../build/legal"
mkdir -p "$out"
cd "$here/../.."   # desktop/ (the Cargo workspace)
cargo about generate --fail -c "$here/about.toml" -m core-ffi/Cargo.toml "$here/about.hbs" > "$out/third-party.body"
sparkle="$(find "$here/../build" -path '*SourcePackages/checkouts/Sparkle/LICENSE' -print -quit 2>/dev/null || true)"
{
  sed -n '1,/^MIT License$/p' "$out/third-party.body"
  if [ -n "$sparkle" ]; then echo; cat "$sparkle"; fi
  sed '1,/^MIT License$/d' "$out/third-party.body"
} > "$out/third-party.txt"
rm "$out/third-party.body"
echo "wrote $out/third-party.txt"
