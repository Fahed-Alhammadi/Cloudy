#!/usr/bin/env bash
# Fetches the Android bundle that users have now, for the update test (tests/android_release.py). Needs bash, git with the
# tags, and gh with a token that may read Actions.
#
#   scripts/android-previous.sh FILE.aab
#       The newest android-X.Y.Z tag whose release run passed (never the tag of this run): the bundle that run kept and sent to
#       Google Play. GitHub keeps it for 90 days; after that it is built again from the tag, unsigned (needs Java and the
#       Android SDK). It fails when it finds nothing: an update that was not tried must not look like one that works.
set -euo pipefail

out="$(realpath -m "${1:?usage: scripts/android-previous.sh FILE.aab}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"; git worktree prune' EXIT

run() { # TAG: the release run of this tag that passed
  gh api "repos/$GITHUB_REPOSITORY/actions/workflows/android.yml/runs?event=push&status=success&branch=$1&per_page=1" \
    --jq '.workflow_runs[0].id // empty'
}

for tag in $(git tag --list 'android-[0-9]*' --sort=-version:refname); do
  [ "$tag" != "${GITHUB_REF_NAME:-}" ] || continue
  id="$(run "$tag")" || { echo "::error::GitHub did not say which run released $tag: $id"; exit 1; }
  # Only a number is a yes: on an error gh prints GitHub's answer here too.
  [[ "$id" =~ ^[0-9]+$ ]] || { echo "$tag: no release run that passed"; continue; }
  if gh run download "$id" --repo "$GITHUB_REPOSITORY" --name play-bundle --dir "$work/kept"; then
    mapfile -t found < <(find "$work/kept" -name '*.aab')
    [ "${#found[@]}" = 1 ] || { echo "::error::$tag: ${#found[@]} bundles in run $id"; exit 1; }
    cp "${found[0]}" "$out"
    echo "$tag: the bundle of its release run $id"
  else
    echo "$tag: its bundle is no longer kept, built again from the tag"
    git worktree add --detach "$work/tag" "$tag"
    (cd "$work/tag/android" && ./gradlew --no-daemon bundleRelease)
    cp "$work/tag/android/app/build/outputs/bundle/release/app-release.aab" "$out"
  fi
  sha256sum "$out"
  exit 0
done
echo "::error::No earlier Android release found"
exit 1
