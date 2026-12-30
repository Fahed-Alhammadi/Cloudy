#!/usr/bin/env bash
# GitHub release of the desktop app, in steps, so that nothing is public before its files were checked
# (.github/workflows/desktop.yml, on a desktop-X.Y.Z tag). Needs gh, GH_TOKEN (contents: write), GITHUB_REPOSITORY.
#
#   ASSETS=DIR scripts/github-release.sh draft desktop-X.Y.Z
#       Makes the draft vX.Y.Z on that tag with every file in ASSETS: the packages, their updater signatures and
#       latest.json, which installed apps on every system read from releases/latest/download/. They do not see a draft.
#       The notes list the commits that touched desktop/ since the last public version (a tag whose
#       release failed does not count). A draft that is already there (an earlier try) is deleted and made again.
#   ASSETS=DIR CHECKED=DIR scripts/github-release.sh publish desktop-X.Y.Z
#       Makes that same draft public and Latest, when its files are exactly those in ASSETS (SHA-256) and every package
#       stands in the *.sha256 lists in CHECKED (written by desktop/app/scripts/check-package.mjs). Makes the draft
#       first when an earlier try deleted it.
#   scripts/github-release.sh discard desktop-X.Y.Z
#       After a failure: deletes the draft and says how to go on.
#
# A public release is never changed or deleted: then draft and discard do nothing, and publish only says so. publish
# writes published=now|before to GITHUB_OUTPUT. All steps can be run again.
# Only the desktop app has GitHub releases: the server's changes are in CHANGELOG.md, the phone apps' in the stores.
# Tested by scripts/github-release-test.sh.
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }
usage() { echo "usage: $0 draft|publish|discard desktop-X.Y.Z" >&2; exit 2; }
[ $# -eq 2 ] || usage
what=$1 tag=$2 version=${2#desktop-}
[[ "$tag" =~ ^desktop-[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage
api="repos/$GITHUB_REPOSITORY/releases"

# Which releases stand on this tag: the ids of its drafts, and of the public one. A question GitHub does not answer ends
# the script: never a guess.
look() {
  local all
  all=$(gh api --paginate "$api?per_page=100" --jq ".[] | select(.tag_name == \"$tag\") | \"\(.id) \(.draft)\"") ||
    fail "GitHub did not say which releases there are"
  drafts=$(awk '$2 == "true" { print $1 }' <<<"$all")
  public=$(awk '$2 == "false" { print $1 }' <<<"$all")
}

delete_drafts() {
  local id
  for id in $drafts; do
    gh api -X DELETE "$api/$id" >/dev/null
    echo "Deleted the draft of v$version ($id)"
  done
}

have_assets() { if [ -z "${ASSETS:-}" ] || [ -z "$(ls -A "$ASSETS" 2>/dev/null)" ]; then fail "no packages in ASSETS"; fi; }

# "SHA-256  name" of every file in ASSETS.
sums() { (cd "$ASSETS" && for f in *; do printf '%s  %s\n' "$(sha256sum <"$f" | cut -d' ' -f1)" "$f"; done) | LC_ALL=C sort -k2; }

# "- text (commit)" of every commit that touched desktop/ since the highest public version below this one.
notes() {
  local all prev
  all=$(gh api --paginate "$api?per_page=100" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') ||
    fail "GitHub did not say which releases are public"
  prev=$({ sed -n 's/^desktop-//p' <<<"$all" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; echo "$version"; } |
    sort -uV | grep -B1 -x -F "$version" | head -1)
  [ "$prev" != "$version" ] || prev=
  echo "## What's changed"
  git log --no-merges --format='- %s (%h)' ${prev:+"desktop-$prev"..}"$tag" -- desktop
  if [ -n "$prev" ]; then echo; echo "Since v$prev."; fi
}

make_draft() {
  local text
  have_assets
  text=$(notes)
  delete_drafts
  gh release create "$tag" "$ASSETS"/* --verify-tag --draft --title "v$version" --notes-file - <<<"$text"
  echo "Made the draft of v$version"
}

# The draft holds exactly the files in ASSETS, by the SHA-256 GitHub made of what it stored.
same_files() { # ID
  local held='' try
  for try in 1 2 3 4 5 6; do
    held=$(gh api --paginate "$api/$1/assets?per_page=100" --jq '.[] | "\((.digest // "none") | ltrimstr("sha256:"))  \(.name)"') ||
      fail "GitHub did not say which files the draft holds"
    held=$(LC_ALL=C sort -k2 <<<"$held")
    [ "$held" != "$(sums)" ] || return 0
    [ "$try" = 6 ] || sleep "${WAIT:-5}" # GitHub may still be reading a file that was just sent
  done
  diff <(sums) <(echo "$held") >&2 || true
  fail "the files in the draft are not the files of this run"
}

all_checked() {
  local line found=0
  [ -d "${CHECKED:-}" ] || fail "no lists in CHECKED"
  while read -r line; do
    case "$line" in *.exe | *.deb | *.AppImage | *.dmg | *.app.tar.gz) ;; *) continue ;; esac
    grep -qxFr --include='*.sha256' -e "$line" "$CHECKED" || fail "${line#*  } was not checked, or another file was"
    found=$((found + 1))
  done < <(sums)
  [ "$found" -eq 7 ] || fail "$found packages instead of 7"
}

# Installed apps update to the release that is Latest: an older version must never take its place.
newest() {
  local all top
  all=$(gh api --paginate "$api?per_page=100" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') ||
    fail "GitHub did not say which releases are public"
  top=$( (sed -n 's/^desktop-//p' <<<"$all"; echo "$version") | sort -V | tail -1)
  [ "$top" = "$version" ] || fail "v$top is public already, and newer"
}

published() { echo "published=$1" >>"${GITHUB_OUTPUT:-/dev/null}"; }

case "$what" in
  draft)
    look
    if [ -n "$public" ]; then echo "v$version is public already: nothing is changed"; exit 0; fi
    make_draft
    ;;
  publish)
    look
    if [ -n "$public" ]; then
      echo "v$version is public already: nothing is changed"
      published before
      exit 0
    fi
    have_assets
    all_checked
    newest
    if [ "$(wc -w <<<"$drafts")" -ne 1 ]; then make_draft; look; fi
    [ "$(wc -w <<<"$drafts")" -eq 1 ] || fail "there is not exactly one draft of v$version"
    same_files "$drafts"
    gh api -X PATCH "$api/$drafts" -F draft=false -f make_latest=true >/dev/null
    echo "Published v$version"
    published now
    ;;
  discard)
    look
    if [ -n "$public" ]; then
      echo "::error::v$version is public, but its run did not end well (see the job that failed). Nothing was deleted: a public release is never changed. Is a file wrong? Fix it and release the next version number."
      exit 0
    fi
    delete_drafts
    echo "::error::v$version was not published: a job failed or was cancelled. Is it a fault in Cloudy or its packages? Fix it and release the next version number; the tag $tag stays where it is. Did only a runner or a service fail? Run the failed jobs again: the same files are checked, and the draft is made again."
    ;;
  *) usage ;;
esac
