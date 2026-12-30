#!/usr/bin/env bash
# Tests scripts/github-release.sh, which decides what installed apps update to: with a fake gh that keeps its releases in
# a folder. Needs bash, git and jq. Every case has its own new folder and files are moved aside, never deleted; only
# the temporary folder as a whole goes at the end.
set -euo pipefail

RELEASE="$(cd "$(dirname "$0")" && pwd)/github-release.sh"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK:?}"' EXIT
failed=0
expect() { # NAME WANT GOT
  if [ "$2" = "$3" ]; then echo "ok    $1"; else
    echo "FAIL  $1: want '$2', got '$3'" >&2
    sed 's/^/      /' "$WORK/log" >&2
    failed=1
  fi
}

# The fake GitHub: $GH/<id>/{tag,draft,files/}, and $GH/latest with the id marked Latest.
mkdir "$WORK/bin" "$WORK/repo" "$WORK/aside"
cat >"$WORK/bin/gh" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
[ -z "${GH_DOWN:-}" ] || { echo '{"message":"Server Error"}'; exit 1; }
sum() { sha256sum <"$1" | cut -d' ' -f1; }
if [ "$1 $2" = "release create" ]; then
  tag=$3; shift 3
  id=$(($(cat "$GH/next") + 1)); echo "$id" >"$GH/next"
  mkdir -p "$GH/$id/files"; echo "$tag" >"$GH/$id/tag"; echo false >"$GH/$id/draft"
  while [ $# -gt 0 ]; do
    case "$1" in
      --draft) echo true >"$GH/$id/draft" ;;
      --verify-tag) git rev-parse -q --verify "refs/tags/$tag" >/dev/null ;;
      --title) echo "$2" >"$GH/$id/title"; shift ;;
      --notes-file) [ "$2" = - ]; cat >"$GH/$id/notes"; shift ;;
      -*) echo "unexpected $1" >&2; exit 2 ;;
      *) [ "${1##*/}" = "${GH_LOSES:-}" ] && lost=1; [ -n "${lost:-}" ] || cp "$1" "$GH/$id/files/" ;;
    esac
    shift
  done
  [ -z "${GH_SPOILS:-}" ] || echo spoiled >"$GH/$id/files/$GH_SPOILS"
  [ -z "${lost:-}" ]
  exit
fi
[ "$1" = api ]; shift
method=GET path='' filter=. latest='' publish=''
while [ $# -gt 0 ]; do
  case "$1" in
    --paginate) ;;
    -X) method=$2; shift ;;
    --jq) filter=$2; shift ;;
    -F | -f) case "$2" in draft=false) publish=1 ;; make_latest=true) latest=1 ;; *) exit 2 ;; esac; shift ;;
    *) path=$1 ;;
  esac
  shift
done
path=${path%%\?*}
id=${path#repos/o/r/releases/}; id=${id%/assets}
case "$method $path" in
  "GET repos/o/r/releases")
    for d in "$GH"/[0-9]*/; do
      jq -n --arg id "$(basename "$d")" --arg t "$(cat "$d/tag")" --argjson d "$(cat "$d/draft")" \
        '{id: ($id | tonumber), tag_name: $t, draft: $d, prerelease: false}'
    done | jq -s . | jq -r "$filter" ;;
  "GET repos/o/r/releases/"*/assets)
    for f in "$GH/$id/files"/*; do
      jq -n --arg n "${f##*/}" --arg d "sha256:$(sum "$f")" '{name: $n, digest: $d}'
    done | jq -s . | jq -r "$filter" ;;
  "DELETE repos/o/r/releases/"*)
    [ "$(cat "$GH/$id/draft")" = true ] || { echo "deletes a public release" >&2; exit 2; }
    mkdir -p "$GH/deleted"; mv "$GH/$id" "$GH/deleted/" ;;
  "PATCH repos/o/r/releases/"*)
    [ -n "$publish" ]; echo false >"$GH/$id/draft"; [ -z "$latest" ] || echo "$id" >"$GH/latest" ;;
  *) echo "unexpected: $method $path" >&2; exit 2 ;;
esac
FAKE
command -v sha256sum >/dev/null || printf '#!/bin/sh\nexec shasum -a 256 "$@"\n' >"$WORK/bin/sha256sum" # a Mac
chmod +x "$WORK/bin/"*
export PATH="$WORK/bin:$PATH" GITHUB_REPOSITORY=o/r GITHUB_OUTPUT="$WORK/out" WAIT=0

cd "$WORK/repo"
g() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@"; }
g init -q -b main .
mkdir desktop
change() { echo "$1" >"$2"; g add -A; g commit -qm "$1"; }
change "first" desktop/a; g tag desktop-1.9.0
change "a server thing" b; change "one that stayed a tag" desktop/a; g tag desktop-1.9.5 # its release failed: never public
change "a desktop thing" desktop/a; g tag desktop-1.10.0

packages=(Cloudy_1.10.0_x64-setup.exe Cloudy_1.10.0_amd64.deb Cloudy_1.10.0_arm64.deb Cloudy_1.10.0_amd64.AppImage
  Cloudy_1.10.0_aarch64.AppImage Cloudy-1.10.0-mac.dmg Cloudy-1.10.0-mac.app.tar.gz)
sha() { (cd "$ASSETS" && sha256sum "$@"); }
aside() { mv "$1" "$(mktemp -d "$WORK/aside/XXXXXX")/"; }
fresh() { # a new GitHub with only 1.9.0, new files, all of them checked
  local new f
  new=$(mktemp -d "$WORK/case-XXXXXX")
  export GH="$new/gh" ASSETS="$new/assets" CHECKED="$new/checked"
  mkdir -p "$GH/1/files" "$ASSETS" "$CHECKED/a" "$CHECKED/b"
  echo 1 >"$GH/next"; echo desktop-1.9.0 >"$GH/1/tag"; echo false >"$GH/1/draft"; echo old >"$GH/1/files/latest.json"; echo 1 >"$GH/latest"
  for f in "${packages[@]}"; do echo "$f $RANDOM" >"$ASSETS/$f"; echo sig >"$ASSETS/$f.sig"; done
  echo feed >"$ASSETS/latest.json"
  sha "${packages[@]:0:3}" >"$CHECKED/a/a.sha256"; sha "${packages[@]:3}" >"$CHECKED/b/b.sha256"
}
go() { : >"$GITHUB_OUTPUT"; if bash "$RELEASE" "$1" "${2:-desktop-1.10.0}" >"$WORK/log" 2>&1; then echo ok; else echo failed; fi; }
# "tag:draft?" of every release, and which one is Latest.
now() { for d in "$GH"/[0-9]*/; do echo "$(cat "$d/tag"):$(cat "$d/draft")"; done | tr '\n' ' '; echo "latest=$(cat "$GH/$(cat "$GH/latest")/tag")"; }
held() { cat "$GH/$1"/files/* | sha256sum; }
OLD="desktop-1.9.0:false latest=desktop-1.9.0"
DRAFT="desktop-1.9.0:false desktop-1.10.0:true latest=desktop-1.9.0"
PUBLIC="desktop-1.9.0:false desktop-1.10.0:false latest=desktop-1.10.0"

fresh
expect "draft" ok "$(go draft)"
expect "a draft is not public" "$DRAFT" "$(now)"
expect "title" v1.10.0 "$(cat "$GH/2/title")"
expect "notes: desktop commits since the last public version" "## What's changed|- a desktop thing ($(git log -1 --format=%h))|- one that stayed a tag ($(git log -1 --format=%h desktop-1.9.5))||Since v1.9.0.|" "$(tr '\n' '|' <"$GH/2/notes")"
expect "publish" ok "$(go publish)"
expect "public and Latest" "$PUBLIC" "$(now)"
expect "says it was now" published=now "$(cat "$GITHUB_OUTPUT")"
echo other >"$ASSETS/latest.json"; before=$(held 2)
expect "draft again after publishing" ok "$(go draft)"
expect "publish again" ok "$(go publish)"
expect "says it was before" published=before "$(cat "$GITHUB_OUTPUT")"
expect "discard after publishing" ok "$(go discard)"
expect "a public release stays as it is" "$PUBLIC $before" "$(now) $(held 2)"

fresh; go draft >/dev/null
echo new >"$ASSETS/latest.json"; go draft >/dev/null
expect "a second draft replaces the first" "$DRAFT new" "$(now) $(cat "$GH/3/files/latest.json")"
expect "discard" ok "$(go discard)"
expect "discard deletes the draft" "$OLD" "$(now)"
expect "discard without a draft" ok "$(go discard)"
expect "publish after a discard makes the draft again" ok "$(go publish)"
expect "and publishes it" "$PUBLIC" "$(now)"

refused() { # NAME: publish fails and nothing is public
  expect "refused: $1" failed "$(go publish)"
  expect "  nothing published" "$DRAFT" "$(now)"
}
drafted() { fresh; go draft >/dev/null; }
drafted; aside "$CHECKED/b/b.sha256"; refused "a check is missing"
drafted; sed 's/^./x/' "$CHECKED/a/a.sha256" >"$WORK/other"; cp "$WORK/other" "$CHECKED/a/a.sha256"; refused "another file was checked"
drafted; echo changed >"$GH/2/files/${packages[0]}"; refused "the draft holds another package"
drafted; echo changed >"$GH/2/files/latest.json"; refused "the draft holds another latest.json"
drafted; aside "$GH/2/files/${packages[1]}.sig"; refused "the draft misses a file"
drafted; echo x >"$GH/2/files/extra"; refused "the draft has a file more"
drafted; aside "$ASSETS/${packages[2]}"; refused "a package is missing in this run"
drafted; ASSETS="$WORK/nothing"; refused "no packages"
drafted; export GH_DOWN=1; refused "GitHub does not answer"; unset GH_DOWN
drafted; mkdir "$GH/9"; echo desktop-1.11.0 >"$GH/9/tag"; echo false >"$GH/9/draft"; echo 9 >"$GH/latest"
expect "refused: a newer version is public" failed "$(go publish)"
expect "  it stays Latest" "desktop-1.9.0:false desktop-1.10.0:true desktop-1.11.0:false latest=desktop-1.11.0" "$(now)"
fresh; export GH_SPOILS=${packages[3]}; expect "refused: GitHub stored a file wrong" failed "$(go publish)"; unset GH_SPOILS
expect "  nothing published" "$DRAFT" "$(now)"
fresh; export GH_LOSES=${packages[3]}; expect "an upload breaks off" failed "$(go draft)"; unset GH_LOSES
expect "the next try starts again" "ok $DRAFT" "$(go draft) $(now)"
fresh; expect "no such tag" failed "$(go draft desktop-7.7.7)"
fresh; for bad in desktop-1.2 v1.2.3 desktop-1.2.3x; do expect "not a release tag: $bad" failed "$(go draft "$bad")"; done
expect "a wrong tag made nothing" "$OLD" "$(now)"

[ "$failed" = 0 ] || { echo "github-release test failed" >&2; exit 1; }
echo "github-release test passed"
