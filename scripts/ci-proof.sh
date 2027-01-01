#!/usr/bin/env bash
# Finds out whether a pull request, a push to main or a release tag still has to be tested, so that nothing is tested
# twice. When unsure, it has to be. Needs bash, git (with the whole history and the tags) and gh with a token that may read Actions.
#
#   scripts/ci-proof.sh same-files WORKFLOW TAGS
#       Writes tested=true|false to GITHUB_OUTPUT. Reads BEFORE, what main was before a push to it. True:
#       - a pull request run of WORKFLOW really ran its tests and passed with the same files of this product, and main
#         gained no commit since then that touches them. Only a run from before this one counts. Other
#         files may differ: main takes only a pull request that holds all of main, so one that waits is put on top of every
#         other product's change and would be tested again each time. The product's files are the "paths" of WORKFLOW, read
#         from there.
#       - or, on main, this commit has a release tag like TAGS ("desktop-[0-9]*"): the run of the tag answers for it.
#       A release tag asks the same question about the files it releases, the new version number included: so only a run from
#       after the version was raised can match, as a rule that of the pull request that raised it. What the release then does
#       not skip: building from nothing, the audit, the check of the built files.
#       Always false for a run by hand and the weekly run.
#   scripts/ci-proof.sh this-commit WORKFLOW
#       For a release tag whose tests are long. Writes tested=true when a pull request run of WORKFLOW really ran its tests
#       and passed for this very commit and main took it as it is (its own line of commits has it, so that run already held
#       all of main). A run by hand of the tag tests everything.
#   scripts/ci-proof.sh paths WORKFLOW
#       Prints the product's files as git takes them. Fails when it cannot read them for sure.
#   scripts/ci-proof.sh test-job WORKFLOW
#       Prints the job that shows whether a run tested.
#   scripts/ci-proof.sh release-jobs WORKFLOW
#       Prints the jobs only a release has. Any other job that was skipped makes a run no proof.
#   scripts/ci-proof.sh on-main
#       Fails for a tag on a commit that main does not have: a release holds only what was merged. An older commit of
#       main is fine. Asks nothing on a branch.
# Tested by scripts/ci-proof-test.sh.
set -euo pipefail

runs() { gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$1/runs?$2" --jq "$3"; }

test_job() { # WORKFLOW
  case "$1" in
    android.yml | ios.yml) echo build ;;
    desktop.yml) echo 'Core and checks (Linux)' ;;
    server.yml) echo test ;;
    *) return 1 ;;
  esac
}

# As GitHub names a skipped job: a matrix is not filled in. A job missing here only means that more is tested.
release_jobs() { # WORKFLOW
  case "$1" in
    android.yml | ios.yml) echo publish ;;
    desktop.yml) printf '%s\n' 'Draft release' 'Publish the checked files' 'Delete the draft after a failure' ;;
    server.yml) printf '%s\n' image "Check the image (\${{ matrix.arch }})" publish ;;
    *) return 1 ;;
  esac
}

# A run whose tests were skipped passes too, but proves nothing: every job must have passed, except those of a release.
really_ran() { # WORKFLOW RUN
  local job release jobs conclusion name ran=no
  job="$(test_job "$1")" && release="$(release_jobs "$1")" || return 1
  jobs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$2/jobs?per_page=100" \
    --jq '.jobs[] | "\(.conclusion) \(.name)"')" || return 1
  while read -r conclusion name; do
    if [ "$conclusion" = success ]; then
      if [ "$name" = "$job" ]; then ran=yes; fi
    elif [ "$conclusion" != skipped ] || ! grep -qxF -- "$name" <<<"$release"; then
      return 1
    fi
  done <<<"$jobs"
  [ "$ran" = yes ]
}

# The list under "paths: &paths", which pushes and pull requests share. Only the forms that mean the same to GitHub and to
# git are taken: names, *, ** between slashes, and exclusions after everything else. The list must hold the workflow itself.
paths() { # WORKFLOW
  awk -v self=".github/workflows/$1" '
    /^    paths: &paths$/ { lists++; on = 1; next }
    /^    paths: \*paths$/ { shared++; on = 0; next }
    /^ *paths(-ignore)?:/ { bad = 1 }
    on && /^ *(#.*)?$/ { next }
    on && /^      - / {
      sub(/^      - */, ""); sub(/ +#.*$/, ""); gsub(/\047/, "")
      not = sub(/^!/, "")
      plain = "/" $0 "/"
      gsub(/\/\*\*\//, "//", plain); gsub(/\/\*\*\//, "//", plain)
      if ($0 !~ /^[A-Za-z0-9_.*\/-]+$/ || plain ~ /\*\*/ || (excluded && !not)) bad = 1
      if (not) excluded = 1
      else if ($0 == self) found = 1
      print (not ? ":(exclude,glob)" : ":(glob)") $0
      next
    }
    { on = 0 }
    END { exit !(lists == 1 && shared == 1 && found && !bad) }
  ' ".github/workflows/$1"
}

same_files() { # WORKFLOW TAGS
  local base list line found head id number touched
  local files=()
  case "$GITHUB_EVENT_NAME/$GITHUB_REF_TYPE" in
    push/branch)
      if [ -n "$(git tag --points-at HEAD --list "$2")" ]; then
        echo "This commit has a release tag: the run of the tag answers for it."
        return 0
      fi
      base="${BEFORE:-}"
      ;;
    push/tag)
      # All that main has by now, not only up to this commit: the run may have been tested with any of it. on-main has
      # its own message for a commit that main does not have.
      git merge-base --is-ancestor HEAD refs/remotes/origin/main 2>/dev/null || return 1
      base="$(git rev-parse refs/remotes/origin/main)" || return 1
      ;;
    pull_request/*)
      # GitHub checks out the pull request merged into main: the first parent is main.
      git rev-parse --verify --quiet 'HEAD^2' >/dev/null || return 1
      base="$(git rev-parse --verify --quiet 'HEAD^1')" || return 1
      ;;
    *) return 1 ;;
  esac
  [[ "$base" =~ ^[0-9a-f]{40}$ ]] || return 1

  [[ "${GITHUB_RUN_NUMBER:-}" =~ ^[1-9][0-9]*$ ]] || return 1

  list="$(paths "$1")" || { echo "The paths of $1 cannot be read."; return 1; }
  while IFS= read -r line; do files+=("$line"); done <<<"$list"

  found="$(runs "$1" "event=pull_request&status=success&per_page=30" \
    '.workflow_runs[] | "\(.head_sha) \(.id) \(.run_number)"')" || return 1
  while read -r head id number; do
    # On an error gh prints GitHub's answer here too.
    [[ "$head" =~ ^[0-9a-f]{40}$ && "$id" =~ ^[0-9]+$ && "$number" =~ ^[1-9][0-9]*$ ]] || continue
    # A run made after this one was tested with a later main, which may hold changes of the product that are missing here.
    # It is there to be found when an old run is started again; that one keeps its number.
    [ "$number" -lt "$GITHUB_RUN_NUMBER" ] || continue
    # The commit of a deleted or rewritten branch is not in the clone.
    git cat-file -e "$head^{commit}" 2>/dev/null || git fetch --quiet --no-tags origin "$head" 2>/dev/null || continue
    git diff --quiet "$head" HEAD -- "${files[@]}" 2>/dev/null || continue
    # The run tested its commit merged into main as main was then. So every commit main gained counts, one by one: a
    # change that was taken back in between was in that test and is not in these files.
    touched="$(git rev-list --full-history "$base" "^$head" -- "${files[@]}" 2>/dev/null)" || continue
    [ -z "$touched" ] || continue
    really_ran "$1" "$id" || continue
    echo "Pull request run $id of $head passed with the same files of this product."
    return 0
  done <<<"$found"
  return 1
}

this_commit() { # WORKFLOW
  local head id
  [ "$GITHUB_EVENT_NAME" = push ] && [ "$GITHUB_REF_TYPE" = tag ] || return 1
  head="$(git rev-parse HEAD)" || return 1
  git rev-list --first-parent refs/remotes/origin/main | grep -x "$head" >/dev/null || return 1
  while read -r id; do
    # Only a number is a yes: on an error gh prints GitHub's answer here too.
    [[ "$id" =~ ^[0-9]+$ ]] || continue
    really_ran "$1" "$id" || continue
    echo "Pull request run $id passed with this very commit."
    return 0
  done < <(runs "$1" "event=pull_request&status=success&head_sha=$head&per_page=30" \
    ".workflow_runs[] | select(.head_sha == \"$head\") | .id" || true)
  return 1
}

on_main() {
  [ "$GITHUB_REF_TYPE" = tag ] || return 0
  if git merge-base --is-ancestor HEAD refs/remotes/origin/main; then return 0; fi
  echo "::error::main does not have this commit. Merge it first, then run this again: the tag stays where it is."
  return 1
}

case "${1:-}" in
  on-main) on_main ;;
  paths) paths "$2" ;;
  test-job) test_job "$2" ;;
  release-jobs) release_jobs "$2" ;;
  same-files)
    if same_files "$2" "$3"; then tested=true; else tested=false; fi
    echo "tested=$tested" | tee -a "$GITHUB_OUTPUT"
    ;;
  this-commit)
    if this_commit "$2"; then tested=true; else tested=false; fi
    echo "tested=$tested" | tee -a "$GITHUB_OUTPUT"
    ;;
  *)
    sed -n '2,/^set /p' "$0" | sed '$d'
    exit 2
    ;;
esac
