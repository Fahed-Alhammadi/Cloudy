#!/usr/bin/env bash
# Tests scripts/ci-proof.sh, which decides whether tests are skipped: a mistake there would go
# unseen. Needs bash and git; GitHub's answers are faked.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROOF="$ROOT/scripts/ci-proof.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failed=0
expect() { # NAME WANT GOT
  if [ "$2" = "$3" ]; then echo "ok    $1"; else
    echo "FAIL  $1: want $2, got $3" >&2
    failed=1
  fi
}

mkdir "$WORK/bin" "$WORK/repo"
# The fake gh: FAKE_PR ("commit run number" lines), FAKE_RUN and FAKE_JOBS ("conclusion name" lines) are the filtered answers, "error" a failed call.
cat >"$WORK/bin/gh" <<'FAKE'
#!/usr/bin/env bash
case "$2" in
  *"/desktop.yml/runs?event=pull_request&status=success&head_sha=$(git rev-parse HEAD)&"*) answer="$FAKE_RUN" ;;
  *"/desktop.yml/runs?event=pull_request&status=success&per_page"*) answer="$FAKE_PR" ;;
  "repos/o/r/actions/runs/4711/jobs?"*) answer="$FAKE_JOBS" ;;
  "repos/o/r/actions/runs/4712/jobs?"*) answer=$'success plan\nskipped Core and checks (Linux)' ;; # tested nothing
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
if [ "$answer" = error ]; then echo '{"message":"Server Error"}'; exit 1; fi
printf '%s\n' "$answer"
FAKE
chmod +x "$WORK/bin/gh"
export PATH="$WORK/bin:$PATH" GITHUB_REPOSITORY=o/r GITHUB_OUTPUT="$WORK/out"
# As GitHub names the jobs of a pull request that was tested.
TESTED='success plan
success Core and checks (Linux)
success audit
success Windows (tests, NSIS x64)
skipped Draft release
skipped Publish the checked files
skipped Delete the draft after a failure'
export FAKE_RUN="" FAKE_PR="" FAKE_JOBS="$TESTED" GITHUB_EVENT_NAME=push GITHUB_REF_TYPE=branch BEFORE="" GITHUB_RUN_NUMBER=8

# "origin" is what GitHub has: also the commits of deleted branches.
git init -q -b main "$WORK/origin"
git -C "$WORK/origin" config uploadpack.allowAnySHA1InWant true
cd "$WORK/repo"
g() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@"; }
g init -q -b main .
g remote add origin "$WORK/origin"
commit() { # FILE
  mkdir -p "$(dirname "$1")"
  echo "$RANDOM $RANDOM" >>"$1"
  g add -A
  g commit -qm "$1"
  g rev-parse HEAD
}
workflow() { # PATHS, one per line
  mkdir -p .github/workflows
  {
    printf 'on:\n  push:\n    branches: [main]\n    paths: &paths\n'
    while IFS= read -r line; do echo "      $line"; done <<<"$1"
    printf '  pull_request:\n    paths: *paths\n\njobs:\n'
  } >.github/workflows/desktop.yml
}
LIST="- 'desktop/**'
- 'LICENSE' # with a remark
- '.github/workflows/desktop.yml'
# Not in the app.
- '!desktop/**/*.md'"
workflow "$LIST"
commit desktop/a.rs >/dev/null
START=$(commit server/a.ts)

same() { # NAME WANT
  : >"$GITHUB_OUTPUT"
  bash "$PROOF" same-files desktop.yml 'desktop-[0-9]*' >"$WORK/log" 2>&1 || true
  expect "$1" "tested=$2" "$(cat "$GITHUB_OUTPUT")"
}

# A pull request merged as it is.
g checkout -q -b pr
PR=$(commit desktop/a.rs)
g checkout -q main
g merge -q --ff-only pr
BEFORE=$START
same "no pull request run" false
FAKE_PR="$PR 4711 7"
same "a pull request merged as it is" true
for GITHUB_EVENT_NAME in workflow_dispatch schedule; do same "never for $GITHUB_EVENT_NAME" false; done
GITHUB_EVENT_NAME=push
FAKE_PR=error same "an error is no yes" false
FAKE_PR='{"message":"Not Found"}' same "an error text is no yes" false
BEFORE="" same "not without knowing what main was before" false
BEFORE=0000000000000000000000000000000000000000 same "not when main before is not there" false
for FAKE_JOBS in "success plan" error ""; do same "not when its tests did not run or GitHub does not say ($FAKE_JOBS)" false; done
for end in skipped failure cancelled null; do
  FAKE_JOBS="${TESTED/success Windows/$end Windows}" same "not when another test job was: $end" false
done
FAKE_JOBS="${TESTED/skipped Draft release/failure Draft release}" same "nor when a release job failed" false
FAKE_JOBS="$TESTED"
FAKE_PR="$PR 4712 7" same "not a run whose tests were skipped" false
FAKE_PR="$PR 4712 7
$PR 4711 7" same "but the run before it that tested" true

# The pull request waits while main moves on, and is then put on top of it. MOVED: what main gained.
onto() { # COMMAND that changes main
  g checkout -q -B main "$START"
  "$@" >/dev/null
  MOVED=$(g rev-parse HEAD)
  g checkout -q -B again "$PR"
  g rebase -q main
}
as_push() { g checkout -q -B main again; BEFORE=$MOVED; GITHUB_EVENT_NAME=push; }
as_pull_request() { # as GitHub checks it out
  g checkout -q --detach "$MOVED"
  g merge -q --no-ff -m merge again
  BEFORE="" GITHUB_EVENT_NAME=pull_request
}
both() { # NAME WANT
  as_pull_request
  same "pull request: $1" "$2"
  as_push
  same "main: $1" "$2"
}
product_change() { commit desktop/b.rs; }
other_change() { commit server/a.ts; commit desktop/README.md; commit Website/index.html; }
taken_back() { commit desktop/b.rs; g revert --no-edit HEAD; }
taken_back_by_merge() { # a side line changes the product, the merge drops it
  g checkout -q -b side
  commit desktop/b.rs
  g checkout -q main
  commit server/a.ts
  g merge -q -s ours -m merge side
  g branch -q -D side
}
onto other_change
both "other files changed in between" true
GITHUB_RUN_NUMBER=7
both "not the run itself" false
GITHUB_RUN_NUMBER=6
both "not a run made later, when an old one is started again" false
GITHUB_RUN_NUMBER=10
both "numbers are compared as numbers" true
GITHUB_RUN_NUMBER=""
both "not without knowing which run asks" false
GITHUB_RUN_NUMBER=8
onto product_change
both "the product's files changed in between" false
onto taken_back
both "changed in between and taken back" false
onto taken_back_by_merge
both "changed in between and taken back by a merge" false
onto other_change
commit desktop/a.rs >/dev/null
both "the pull request itself changed the product again" false
onto other_change
commit server/b.ts >/dev/null
both "the pull request itself changed other files" true
onto other_change
workflow "$LIST
- '!desktop/b.rs'"
commit server/b.ts >/dev/null
both "the list of files changed" false
g checkout -q --detach again
GITHUB_EVENT_NAME=pull_request same "not for a pull request that is not merged into main" false

# The tested commit is not in the clone: its branch was rewritten or deleted.
onto other_change
as_push
g clone -q "$WORK/origin" "$WORK/away" 2>/dev/null
g -C "$WORK/away" pull -q "$WORK/repo" pr
echo gone >>"$WORK/away/server/a.ts"
g -C "$WORK/away" commit -qam "other files"
AWAY=$(g -C "$WORK/away" rev-parse HEAD)
FAKE_PR="$AWAY 4711 7"
same "the commit is nowhere" false
FAKE_PR="$AWAY 4711 7
$PR 4711 7" same "the next run counts when a commit is nowhere" true
g -C "$WORK/away" push -q origin HEAD:refs/heads/kept
same "the commit is fetched" true

# Lists that git might read differently from GitHub are not used.
list() { # NAME WANT LIST
  local got=yes
  workflow "$3"
  bash "$PROOF" paths desktop.yml >"$WORK/log" 2>&1 || got=no
  expect "$1" "$2" "$got"
}
SELF="- '.github/workflows/desktop.yml'"
list "a plain list" yes "$LIST"
list "without the workflow itself" no "- 'desktop/**'"
list "a file after an exclusion" no "$SELF
- '!desktop/a.md'
- 'desktop/a.md'"
list "a pattern git does not have" no "$SELF
- 'desktop/a?.rs'"
list "two stars inside a name" no "$SELF
- 'desktop/**.rs'"
list "an empty list" no "# nothing"
g checkout -q .github

# The real workflows: their lists can be read, and the job that shows whether a run tested is there.
for file in android desktop ios server; do
  got=yes
  (cd "$ROOT" && bash "$PROOF" paths "$file.yml") >"$WORK/log" 2>&1 || got=no
  expect "the paths of $file.yml" yes "$got"
  job=$(bash "$PROOF" test-job "$file.yml")
  got=no
  if grep -qxF "    name: $job" "$ROOT/.github/workflows/$file.yml" || grep -qxF "  $job:" "$ROOT/.github/workflows/$file.yml"; then got=yes; fi
  expect "the job \"$job\" of $file.yml" yes "$got"
  # Skipped in a pull request: only jobs that are there and ask for a tag, or wait for one that does.
  while IFS= read -r job; do
    got=$(awk -v job="$job" '
      /^  [a-z-]+:$/ { name = substr($1, 1, length($1) - 1); on = (name == job); found = 0 }
      /^    name: / { on = (substr($0, 11) == job) }
      on && /^    if: / { found = 1 }
      on && found && /^    runs-on:/ { found = 0 }
      on && /^    needs: image$/ && FILENAME ~ /server.yml$/ { print "yes"; exit }
      on && found && index($0, "github.ref_type == \047tag\047") { print "yes"; exit }
    ' "$ROOT/.github/workflows/$file.yml")
    expect "only a release has the job \"$job\" of $file.yml" yes "${got:-no}"
  done < <(bash "$PROOF" release-jobs "$file.yml")
done

g checkout -q -B main "$START"
commit server/a.ts >/dev/null
FAKE_PR=""
g tag android-1.0.0
same "a tag of another app is not this one" false
g tag desktop-1.0.0
same "a commit with a release tag is left to the tag's run" true
GITHUB_REF_TYPE=tag same "the tag itself without a pull request run" false
GITHUB_REF_TYPE=branch
GITHUB_EVENT_NAME=workflow_dispatch same "nor for a run by hand of a tagged commit" false
GITHUB_EVENT_NAME=push
commit desktop/a.rs >/dev/null
same "nor for a commit after it" false

# A release tag must stand on a commit that main has.
on_main() { # NAME WANT
  local got=yes
  bash "$PROOF" on-main >"$WORK/log" 2>&1 || got=no
  expect "$1" "$2" "$got"
}
GITHUB_REF_TYPE=tag
on_main "not when main is not there to look at" no
g update-ref refs/remotes/origin/main HEAD
on_main "the newest commit of main" yes
commit server/b.ts >/dev/null
on_main "a commit main does not have" no
g checkout -q HEAD~2
on_main "an older commit of main" yes
g checkout -q main
GITHUB_REF_TYPE=branch on_main "a branch is not asked" yes

# A release tag asks for the files it releases. MAIN: what main has when the tag's run asks.
tag() { # NAME WANT [MAIN]
  g update-ref refs/remotes/origin/main "${3:-HEAD}"
  BEFORE=0000000000000000000000000000000000000000 GITHUB_EVENT_NAME=push GITHUB_REF_TYPE=tag same "tag: $1" "$2"
}
g checkout -q -B main "$START"
RAISED=$(commit desktop/version) # the pull request that raised the version, merged as it is
FAKE_PR="$RAISED 4711 7"
tag "the pull request that raised the version passed" true
GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF_TYPE=tag same "tag: a run by hand tests everything" false
FAKE_JOBS="${TESTED/success Windows/skipped Windows}" tag "a test job was skipped" false
FAKE_PR="$RAISED 4712 7" tag "the run tested nothing" false
FAKE_PR=error tag "an error is no yes" false
GITHUB_RUN_NUMBER=7 tag "not a run made later" false
tag "a commit main does not have" false "$START"
other_change >/dev/null
tag "other files changed after it" true
OTHER=$(g rev-parse HEAD)
taken_back >/dev/null
tag "the product changed after it and was taken back" false
g checkout -q --detach "$OTHER"
tag "an older commit, main changed the product since" false main
g checkout -q -B main "$OTHER"
commit desktop/version >/dev/null
tag "the version was raised after the last tested run" false
g update-ref -d refs/remotes/origin/main
BEFORE="" GITHUB_REF_TYPE=tag same "tag: main is not there to look at" false
FAKE_PR=""

# A release whose tests are long: did the pull request of this very commit pass?
this() { # NAME WANT
  : >"$GITHUB_OUTPUT"
  bash "$PROOF" this-commit desktop.yml >"$WORK/log" 2>&1 || true
  expect "$1" "tested=$2" "$(cat "$GITHUB_OUTPUT")"
}
GITHUB_REF_TYPE=tag GITHUB_EVENT_NAME=push
g update-ref refs/remotes/origin/main HEAD
this "a tag whose commit no pull request run passed" false
FAKE_RUN=4711
this "a tag whose commit passed in its pull request" true
for FAKE_RUN in error '{"message":"Not Found"}'; do this "an error is no yes for a tag" false; done
FAKE_RUN=4712
this "nor a run whose tests were skipped" false
FAKE_RUN=4711
GITHUB_REF_TYPE=branch this "not for a branch" false
GITHUB_EVENT_NAME=workflow_dispatch this "not for a run by hand" false
g checkout -q -b side HEAD~1
commit server/c.ts >/dev/null
this "not for a commit main does not have" false
g checkout -q main
g merge -q --no-ff -m merge side
g update-ref refs/remotes/origin/main HEAD
g checkout -q side
this "not for a commit that came in through a merge" false
g checkout -q main

[ "$failed" = 0 ] || { echo "ci-proof test failed" >&2; exit 1; }
echo "ci-proof test passed"
