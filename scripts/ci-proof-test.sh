#!/usr/bin/env bash
# Tests scripts/ci-proof.sh, which decides whether tests are skipped: a mistake there would go
# unseen. Needs bash and git; GitHub's answers are faked.
set -euo pipefail

PROOF="$(cd "$(dirname "$0")" && pwd)/ci-proof.sh"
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
# The fake gh: FAKE_PR and FAKE_COMPARE are the filtered answers, "error" a failed call.
cat >"$WORK/bin/gh" <<'FAKE'
#!/usr/bin/env bash
case "$2" in
  *"/t.yml/runs?event=pull_request&status=success&head_sha=$(git rev-parse HEAD)&"*) answer="$FAKE_RUN" ;;
  *"/t.yml/runs?event=pull_request&status=success"*)
    # The question must be about the files that are checked out.
    [[ "$4" == *"$(git rev-parse 'HEAD^{tree}')"* ]] || exit 2
    answer="$FAKE_PR" ;;
  "repos/o/r/compare/$BEFORE...$PR_HEAD") answer="$FAKE_COMPARE" ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
if [ "$answer" = error ]; then echo '{"message":"Server Error"}'; exit 1; fi
printf '%s\n' "$answer"
FAKE
chmod +x "$WORK/bin/gh"
export PATH="$WORK/bin:$PATH" GITHUB_REPOSITORY=o/r GITHUB_OUTPUT="$WORK/out"
export FAKE_RUN="" FAKE_PR="" FAKE_COMPARE=ahead GITHUB_EVENT_NAME=push GITHUB_REF_TYPE=branch
export BEFORE=1111111111111111111111111111111111111111 PR_HEAD=2222222222222222222222222222222222222222

cd "$WORK/repo"
g() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@"; }
g init -q -b main .
commit() { # FILE
  mkdir -p "$(dirname "$1")"
  echo "$RANDOM $RANDOM" >>"$1"
  g add -A
  g commit -qm "$1"
  g rev-parse HEAD
}
commit server/a.ts >/dev/null

same() { # NAME WANT
  : >"$GITHUB_OUTPUT"
  bash "$PROOF" same-files t.yml 'desktop-[0-9]*' >"$WORK/log" 2>&1 || true
  expect "$1" "tested=$2" "$(cat "$GITHUB_OUTPUT")"
}
same "no pull request run with these files" false
FAKE_PR=$PR_HEAD
same "a pull request run passed with these files" true
FAKE_COMPARE=identical
same "a pull request merged as it is" true
for FAKE_COMPARE in diverged behind error ""; do
  same "not when the pull request was not up to date with main ($FAKE_COMPARE)" false
done
FAKE_COMPARE=ahead
for GITHUB_EVENT_NAME in pull_request workflow_dispatch schedule; do same "never for $GITHUB_EVENT_NAME" false; done
GITHUB_EVENT_NAME=push
FAKE_PR=error
same "an error is no yes" false
FAKE_PR='{"message":"Not Found"}'
same "an error text is no yes" false
FAKE_PR=$PR_HEAD
before=$BEFORE
BEFORE="" same "not without knowing what main was before" false
BEFORE=$before

FAKE_PR=""
g tag android-1.0.0
same "a tag of another app is not this one" false
g tag desktop-1.0.0
same "a commit with a release tag is left to the tag's run" true
GITHUB_REF_TYPE=tag same "never for the tag itself" false
GITHUB_REF_TYPE=branch
GITHUB_EVENT_NAME=workflow_dispatch same "nor for a run by hand of a tagged commit" false
GITHUB_EVENT_NAME=push
commit server/a.ts >/dev/null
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

# A release whose tests are long: did the pull request of this very commit pass?
this() { # NAME WANT
  : >"$GITHUB_OUTPUT"
  bash "$PROOF" this-commit t.yml >"$WORK/log" 2>&1 || true
  expect "$1" "tested=$2" "$(cat "$GITHUB_OUTPUT")"
}
GITHUB_REF_TYPE=tag GITHUB_EVENT_NAME=push
g update-ref refs/remotes/origin/main HEAD
this "a tag whose commit no pull request run passed" false
FAKE_RUN=4711
this "a tag whose commit passed in its pull request" true
for FAKE_RUN in error '{"message":"Not Found"}'; do this "an error is no yes for a tag" false; done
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
