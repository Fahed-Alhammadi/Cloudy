#!/usr/bin/env bash
# Tests scripts/ci-passed.sh, which decides whether a pull request may be merged. Needs bash and jq; GitHub's answers
# are faked.
set -euo pipefail

PASSED="$(cd "$(dirname "$0")" && pwd)/ci-passed.sh"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK:?}"' EXIT
failed=0
SHA=1111111111111111111111111111111111111111

mkdir "$WORK/bin"
# The fake gh: answers the question for the runs from RUNS ("error": a failed call), and keeps what is sent as a status.
cat >"$WORK/bin/gh" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  "api repos/o/r/actions/runs?head_sha=$SHA&event=pull_request&per_page=100 --jq "*)
    [ "$RUNS" != error ] || { echo '{"message":"Server Error"}'; exit 1; }
    jq -r "$4" <<<"{\"workflow_runs\": $RUNS}" ;;
  "api -X POST repos/o/r/statuses/$SHA "*) printf '%s\n' "$@" | sed -n 's/^state=//p; s/^context=/context /p' >>"$WORK/sent" ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
FAKE
chmod +x "$WORK/bin/gh"
export PATH="$WORK/bin:$PATH" GITHUB_REPOSITORY=o/r GITHUB_SERVER_URL=https://example.com GITHUB_RUN_ID=1 WAIT=0 WORK SHA RUNS

run() { # WORKFLOW NUMBER STATUS CONCLUSION
  jq -nc --arg w "$1" --argjson n "$2" --arg s "$3" --arg c "$4" '{name: $w, path: ".github/workflows/\($w).yml", run_number: $n, status: $s, conclusion: (if $c == "" then null else $c end)}'
}
says() { # NAME WANT RUN...
  local name=$1 want=$2 got
  shift 2
  if [ "${1:-}" = error ]; then RUNS=error; else RUNS=$(printf '%s\n' "$@" | jq -sc .); fi
  : >"$WORK/sent"
  bash "$PASSED" "$SHA" >"$WORK/log" 2>&1 || echo "exit" >>"$WORK/sent"
  got=$(sort "$WORK/sent" | tr '\n' ' ')
  if [ "$got" = "$want" ]; then echo "ok    $name"; else
    echo "FAIL  $name: want '$want', got '$got'" >&2; sed 's/^/      /' "$WORK/log" >&2; failed=1
  fi
}
ok="context CI passed success " no="context CI passed failure " wait="context CI passed pending "
says "nothing had to run (only texts changed)" "$ok"
says "the starting signal is not a check" "$ok" "$(run pull-request 7 completed cancelled)"
says "the starting signal hides nothing" "$wait" "$(run pull-request 7 completed success)" "$(run server 5 queued '')"
says "all that ran passed" "$ok" "$(run server 5 completed success)" "$(run desktop 9 completed success)"
says "one still runs" "$wait" "$(run server 5 completed success)" "$(run desktop 9 in_progress '')"
says "one waits for a machine" "$wait" "$(run server 5 completed success)" "$(run ios 9 queued '')"
says "one failed" "$no" "$(run server 5 completed failure)" "$(run desktop 9 completed success)"
says "one failed while another still runs" "$no" "$(run server 5 completed failure)" "$(run desktop 9 queued '')"
for c in cancelled timed_out action_required startup_failure stale neutral skipped ''; do
  says "not a pass: '$c'" "$no" "$(run server 5 completed "$c")"
done
says "only the newest run of a workflow counts: passed" "$ok" "$(run server 5 completed cancelled)" "$(run server 6 completed success)"
says "only the newest run of a workflow counts: failed" "$no" "$(run server 6 completed failure)" "$(run server 5 completed success)"
says "GitHub does not answer: no word at all" "exit " error

[ "$failed" = 0 ] || { echo "ci-passed test failed" >&2; exit 1; }
echo "ci-passed test passed"
