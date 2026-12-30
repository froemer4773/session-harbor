#!/usr/bin/env bash
# Starttest des App-Images: bauen, starten, einrichten, neu starten. Aufruf im Repo-Ordner.
set -euo pipefail
cd "$(dirname "$0")/../.."
IMG=sessionharbor:smoke
NAME=sh-smoke-$$
trap 'docker rm -fv "$NAME" >/dev/null 2>&1 || true' EXIT
fail() { echo "FEHLER: $*" >&2; docker logs "$NAME" 2>&1 | tail -20 >&2; exit 1; }

docker build -t "$IMG" .
docker run --rm "$IMG" sh -c '[ ! -e /app/data ] && [ ! -e /app/.git ] && ! command -v tmux && command -v ssh ssh-keygen ssh-keyscan' >/dev/null \
  || fail "Image-Inhalt stimmt nicht"

docker run -d --name "$NAME" -p 127.0.0.1::3100 "$IMG" >/dev/null
url() { echo "http://$(docker port "$NAME" 3100/tcp | head -1)"; }
wait_up() { for _ in $(seq 30); do curl -fsS "$(url)/api/health" >/dev/null 2>&1 && return; sleep 1; done; fail "antwortet nicht"; }
wait_up
# Anfrage mit passendem Origin; das Sitzungs-Cookie ist Secure, deshalb von Hand weitergegeben.
post() { local u; u=$(url); curl -sS -D - -H "Origin: $u" -H 'Content-Type: application/json' -d "$2" "$u$1"; }
cookie() { grep -i '^set-cookie: sid=' | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r'; }

CODE=$(docker exec "$NAME" cat /data/setup-code)
C=$(post /api/auth/setup "{\"code\":\"$CODE\",\"username\":\"test\",\"password\":\"ein-langes-passwort\"}" | cookie) || fail "Einrichtung"
[ "$(curl -sS -H "Cookie: $C" "$(url)/api/sessions")" = "[]" ] || fail "Sessionliste"
curl -sS -H "Cookie: $C" "$(url)/api/hosts" | grep -q '"localSessions":false' || fail "localSessions"
curl -sS -H "Cookie: $C" "$(url)/api/hosts/ssh-key" | grep -q 'ssh-ed25519' || fail "SSH-Schlüssel"

docker restart "$NAME" >/dev/null
wait_up
post /api/auth/login '{"username":"test","password":"ein-langes-passwort"}' | cookie | grep -q sid= || fail "Anmeldung nach Neustart"
echo "OK: Image startet, Einrichtung und Daten überstehen den Neustart."
