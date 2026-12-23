#!/usr/bin/env bash
# Läuft auf dem Pi: aktualisieren, bauen, Dienst neu starten, Health-Check.
set -euo pipefail

cd "$(dirname "$0")/.."

# Zuerst aktualisieren und das Skript danach neu starten: Bash liest Skripte
# beim Ausführen, ein Pull mitten im Lauf würde sonst die alte Fassung weiterlaufen lassen.
if [ -z "${DEPLOY_PULLED:-}" ]; then
  echo "==> git pull"
  git pull --ff-only
  # Ein flacher Klon (frühere Installationen mit --depth 1) kennt die Commit-Anzahl nicht, die Versionsnummer braucht sie.
  if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
    echo "==> Verlauf vervollständigen (git fetch --unshallow)"
    git fetch --unshallow
  fi
  DEPLOY_PULLED=1 exec ./scripts/deploy.sh "$@"
fi

# Per SSH ohne Login-Shell ist nvm nicht geladen und es greift das System-Node.
# Dieselbe Version wie der Dienst nutzen (siehe .nvmrc).
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  . "$NVM_DIR/nvm.sh"
  nvm use >/dev/null
fi
# Gleiche Prüfung wie in doctor.sh.
v="$(node -p 'process.versions.node')"; major="${v%%.*}"; minor="$(echo "$v" | cut -d. -f2)"
if ! { [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 12 ]; }; }; then
  echo "FEHLER: Node $(node -v) gefunden, benötigt wird >= 22.12." >&2
  exit 1
fi
echo "Node $(node -v)"

echo "==> Dienstdatei aktualisieren"
./scripts/install.sh >/dev/null

# PORT aus der Dienst-Konfiguration übernehmen, falls gesetzt.
ENV_FILE="$HOME/.config/session-harbor.env"
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
PORT="${PORT:-3100}"
# Die App lauscht auf HOST aus der Konfiguration (z. B. die LAN-Adresse), nicht auf 127.0.0.1: dort würde der Health-Check ins Leere laufen.
CHECK_HOST="${HOST:-127.0.0.1}"
[ "$CHECK_HOST" = "0.0.0.0" ] && CHECK_HOST="127.0.0.1"

echo "==> npm ci"
npm ci

echo "==> build"
npm run build

echo "==> Dienst neu starten"
systemctl --user restart session-harbor.service

echo "==> Health-Check ($CHECK_HOST:$PORT)"
for _ in $(seq 1 15); do
  if curl -fsS "http://$CHECK_HOST:$PORT/api/health" >/dev/null 2>&1; then
    echo "OK: App läuft."
    exit 0
  fi
  sleep 1
done

echo "FEHLER: App antwortet nicht. Log:" >&2
journalctl --user -u session-harbor.service -n 30 --no-pager >&2
exit 1
