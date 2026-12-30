#!/usr/bin/env bash
# Finds out whether a push to main still has to be tested, so that nothing is tested twice. When
# unsure, it has to be. Needs bash, git (with the whole history and the tags) and gh with a token
# that may read Actions.
#
#   scripts/ci-proof.sh same-files WORKFLOW TAGS
#       Writes tested=true|false to GITHUB_OUTPUT. Reads BEFORE, what main was before the push. True:
#       - a pull request run of WORKFLOW passed with exactly these files, or
#       - this commit has a release tag like TAGS ("desktop-[0-9]*"): the run of the tag tests it.
#       Always false for a tag, a pull request and a run by hand: a release tests everything itself.
#   scripts/ci-proof.sh on-main
#       Fails for a tag on a commit that main does not have: a release holds only what was merged. An older commit of
#       main is fine. Asks nothing on a branch.
# Tested by scripts/ci-proof-test.sh.
set -euo pipefail

runs() { gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$1/runs?$2" --jq "$3"; }

same_files() { # WORKFLOW TAGS
  local tree head
  [ "$GITHUB_EVENT_NAME" = push ] && [ "$GITHUB_REF_TYPE" = branch ] || return 1
  if [ -n "$(git tag --points-at HEAD --list "$2")" ]; then
    echo "This commit has a release tag: the run of the tag tests everything."
    return 0
  fi
  [[ "${BEFORE:-}" =~ ^[0-9a-f]{40}$ ]] || return 1
  tree="$(git rev-parse 'HEAD^{tree}')" || return 1
  head="$(runs "$1" "event=pull_request&status=success&per_page=30" \
    "[.workflow_runs[] | select(.head_commit.tree_id == \"$tree\") | .head_sha] | first // empty")" || return 1
  # Only a commit is a yes: on an error gh prints GitHub's answer here too.
  [[ "$head" =~ ^[0-9a-f]{40}$ ]] || return 1
  # The run tested the pull request merged into main. Those are these files only if the pull
  # request already held all of main.
  case "$(gh api "repos/$GITHUB_REPOSITORY/compare/$BEFORE...$head" --jq .status || true)" in
    ahead | identical) echo "The pull request run of $head passed with the same files." ;;
    *) return 1 ;;
  esac
}

on_main() {
  [ "$GITHUB_REF_TYPE" = tag ] || return 0
  if git merge-base --is-ancestor HEAD refs/remotes/origin/main; then return 0; fi
  echo "::error::main does not have this commit. Merge it first, then run this again: the tag stays where it is."
  return 1
}

case "${1:-}" in
  on-main) on_main ;;
  same-files)
    if same_files "$2" "$3"; then tested=true; else tested=false; fi
    echo "tested=$tested" | tee -a "$GITHUB_OUTPUT"
    ;;
  *)
    sed -n '2,/^set /p' "$0" | sed '$d'
    exit 2
    ;;
esac
