#!/usr/bin/env bash
# Update test: an older image makes an account, files, a share, a group and a link; the new image then starts on the
# same volumes and must have all of it (bash, curl, Python 3 and Docker only).
#   tests/upgrade.sh <old image> [new image]        (default new image cloudy:local; port 18081, throwaway volumes)
set -euo pipefail

OLD=${1:?usage: tests/upgrade.sh <old image> [new image]}
NEW=${2:-cloudy:local}
NAME=cloudy-upgrade
BASE=http://127.0.0.1:18081
WORK=$(mktemp -d)
failed=0

ok() { echo "  ok   $*"; }
fail() { echo "  FAIL $*"; failed=1; }
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm -f "$NAME-data" "$NAME-db" >/dev/null 2>&1 || true; }
trap 'cleanup; rm -rf "$WORK"' EXIT

HARDENED=(--security-opt no-new-privileges:true --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID)

start() { # start <image> <extra docker run args...>: on the same volumes
  local image=$1
  shift
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" -p 127.0.0.1:18081:8080 -v "$NAME-data:/data" -v "$NAME-db:/var/lib/cloudy/db" \
    "$@" "$image" >/dev/null
  for _ in $(seq 1 90); do
    curl -fsS "$BASE/status" >/dev/null 2>&1 && return 0
    sleep 1
  done
  docker logs "$NAME" | tail -30
  return 1
}

call() { # call <method> <path> [json]
  curl -fsS -b "$WORK/jar" -c "$WORK/jar" -X "$1" -H 'X-Cloudy-Request: 1' -H 'Content-Type: application/json' ${3:+-d "$3"} "$BASE$2"
}
get() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
expect() { # expect <description> <actual> <wanted>
  if [ "$2" = "$3" ]; then ok "$1"; else fail "$1: got '$2', wanted '$3'"; fi
}

cleanup
echo "== $OLD: makes the data"
# (With Docker's own capabilities and the old names of the variables: what versions before 2 were run with.)
start "$OLD" -e ADMIN_USER=admin -e ADMIN_PASSWORD=upgrade-admin-password
echo "  $(curl -fsS "$BASE/status")"
call POST /api/login '{"user":"admin","password":"upgrade-admin-password"}' >/dev/null
root=$(call GET /api/me | get "d['rootId']")
folder=$(call POST "/api/nodes/$root/folders" '{"name":"Été 2026"}' | get "d['id']")
file=$(call POST "/api/nodes/$folder/files" '{"name":"note.txt","content":"first"}' | get "d['id']")
curl -fsS -b "$WORK/jar" -X PUT -H 'X-Cloudy-Request: 1' -H 'Content-Type: application/octet-stream' --data-binary second "$BASE/api/nodes/$file/content" >/dev/null
gone=$(call POST "/api/nodes/$root/files" '{"name":"deleted.txt","content":"x"}' | get "d['id']")
call DELETE "/api/nodes/$gone" >/dev/null
call POST "/api/nodes/$file/favorite" '{}' >/dev/null
call POST /api/admin/groups '{"id":"staff"}' >/dev/null
call POST /api/admin/users '{"id":"bob","password":"upgrade-bob-password","displayName":"Bob","groups":["staff"]}' >/dev/null
call POST "/api/nodes/$folder/shares" '{"type":"group","shareWith":"staff"}' >/dev/null
link=$(call POST "/api/nodes/$file/shares" '{"type":"link"}' | get "d['token']")
docker stop "$NAME" >/dev/null

echo "== $NEW: the same volumes"
if start "$NEW" "${HARDENED[@]}" -e CLOUDY_ADMIN_USERNAME=admin -e CLOUDY_ADMIN_PASSWORD=upgrade-admin-password; then ok "starts"; else fail "starts"; exit 1; fi
echo "  $(curl -fsS "$BASE/status")"
expect "the browser is still signed in" "$(call GET /api/me | get "d['id']")" admin
expect "the folder is there" "$(call GET "/api/nodes/$root" | get "[c['name'] for c in d['children']]")" "['Été 2026']"
expect "the file has its newest content" "$(call GET "/api/nodes/$file/download")" second
expect "and its older version" "$(call GET "/api/nodes/$file/versions" | get "len(d)")" 1
expect "the deleted file is in the trash" "$(call GET /api/trash | get "[i['name'] for i in d]")" "['deleted.txt']"
expect "the favorite is kept" "$(call GET /api/favorites | get "[i['id'] for i in d]")" "[$file]"
expect "the public link works" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/public/$link")" 200
rm -f "$WORK/jar"
if call POST /api/login '{"user":"bob","password":"upgrade-bob-password"}' >/dev/null; then ok "the other user signs in"; else fail "the other user signs in"; fi
expect "and sees what the group has" "$(call GET /api/shares/incoming | get "[i['name'] for i in d]")" "['Été 2026']"
docker restart "$NAME" >/dev/null
for _ in $(seq 1 60); do curl -fsS "$BASE/status" >/dev/null 2>&1 && break; sleep 1; done
expect "a second start of the new version works" "$(call GET /api/me | get "d['id']")" bob

if [ $failed != 0 ]; then docker logs "$NAME" | tail -30; echo "update test FAILED"; exit 1; fi
echo "update test passed"
