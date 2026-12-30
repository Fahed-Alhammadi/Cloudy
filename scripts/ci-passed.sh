#!/usr/bin/env bash
# Sums up the checks of a pull request in one word on its commit, the status "CI passed", which main asks for. Only the
# products a change touches are checked, so main cannot ask for each of their workflows by name.
#
#   scripts/ci-passed.sh COMMIT
#       failure: the newest run of a workflow did not pass. pending: one is not finished. success: all passed, or the
#       change touches no product. Needs gh with a token that may read Actions and write statuses, and
#       GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID. When GitHub does not answer it fails and says nothing.
# Used by .github/workflows/ci-passed.yml, tested by scripts/ci-passed-test.sh.
set -euo pipefail

sha=$1
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "not a commit: $sha" >&2; exit 2; }

# "name status conclusion" of the newest run of every workflow that started for this commit's pull request, without the
# one that only gives the signal to look (pull-request.yml).
for try in 1 2 3; do
  if runs=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs?head_sha=$sha&event=pull_request&per_page=100" --jq \
    '[.workflow_runs[] | select(.path != ".github/workflows/pull-request.yml")] | group_by(.path)[] | max_by(.run_number) | "\(.name) \(.status) \(.conclusion)"'); then break; fi
  [ "$try" -lt 3 ] || { echo "::error::GitHub did not say which checks ran" >&2; exit 1; }
  sleep "${WAIT:-10}"
done
echo "${runs:-no product was checked}"

state=success text="Every product this change touches passed"
[ -n "$runs" ] || text="This change touches no product"
if grep -qv ' completed ' <<<"${runs:-x completed success}"; then state=pending text="Checks are still running"; fi
bad=$(sed -n '/ completed success$/d; / completed /p' <<<"$runs")
if [ -n "$bad" ]; then state=failure text="A check did not pass"; fi

gh api -X POST "repos/$GITHUB_REPOSITORY/statuses/$sha" -f state="$state" -f context="CI passed" -f description="$text" \
  -f target_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" >/dev/null
echo "$state: $text"
