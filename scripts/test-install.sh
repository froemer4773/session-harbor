#!/usr/bin/env bash
# Testet die Installation (scripts/setup.sh) auf einem frischen Debian 12 in einem Wegwerf-Container.
# Braucht Docker. Der Container hat systemd und einen Benutzer „pi“, aber weder tmux noch git noch Build-Werkzeuge.
# Es wird nichts auf dem Rechner verändert, auf dem du das ausführst; der Container wird am Ende gelöscht.
#
# Aufruf im Repo-Ordner: ./scripts/test-install.sh [--keep] [--github]
#   --keep:   Container nicht löschen, zum Nachsehen
#   --github: den ganzen Weg wie ein neuer Benutzer testen: kein Kopieren des Arbeitsordners, sondern der Einzeiler aus der README
#             (curl … | bash, Programm kommt per git clone von GitHub). Prüft also den gepushten Stand von main.
# Dauer: einige Minuten (Pakete laden, App bauen). Download: rund 500 MB.
set -euo pipefail

APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="session-harbor-install-test"
NAME="session-harbor-install-test-$$"
KEEP=0; GITHUB=0
for a in "$@"; do case "$a" in --keep) KEEP=1 ;; --github) GITHUB=1 ;; *) echo "Unbekannte Option: $a" >&2; exit 2 ;; esac; done
command -v docker >/dev/null || { echo "Docker fehlt." >&2; exit 1; }

if [ -t 1 ]; then G=$'\e[32m'; R=$'\e[31m'; B=$'\e[1m'; N=$'\e[0m'; else G=""; R=""; B=""; N=""; fi
FAILS=0
check() { # check "Beschreibung" Befehl...
  local what="$1"; shift
  if "$@" >/dev/null 2>&1; then printf '  %s✓%s %s\n' "$G" "$N" "$what"; else printf '  %s✗%s %s\n' "$R" "$N" "$what"; FAILS=$((FAILS + 1)); fi
}
# Befehl als Benutzer pi im Container, mit Zugang zu dessen systemd-Benutzerdiensten.
px() { docker exec -u pi -e HOME=/home/pi -e XDG_RUNTIME_DIR=/run/user/1000 -e DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus "$NAME" "$@"; }

cleanup() {
  if [ "$KEEP" = 1 ]; then echo "Container bleibt: docker exec -it -u pi $NAME bash   (löschen: docker rm -f $NAME)"; return; fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "${B}Image bauen${N}"
docker build -q -t "$IMAGE" -f "$APPDIR/test/install/Dockerfile" "$APPDIR/test/install" >/dev/null

echo "${B}Container starten (frisches Debian mit systemd)${N}"
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
for _ in $(seq 1 30); do docker exec "$NAME" systemctl is-system-running 2>/dev/null | grep -Eq 'running|degraded' && break; sleep 1; done
# Wie bei einer Anmeldung: der Benutzerdienst-Manager von „pi“ läuft.
docker exec "$NAME" systemctl start user@1000.service
for _ in $(seq 1 20); do px systemctl --user show-environment >/dev/null 2>&1 && break; sleep 1; done

SETUP_ARGS="--yes --lan --http --install-claude"
if [ "$GITHUB" = 1 ]; then
  echo "${B}Setup wie in der README: curl … | bash (Programm per git clone von GitHub, setup.sh $SETUP_ARGS)${N}"
  if ! px bash -c "curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh | bash -s -- $SETUP_ARGS" 2>&1 | sed 's/^/    /'; then
    printf '  %s✗%s setup.sh ist mit einem Fehler beendet worden (Ausgabe oben)\n' "$R" "$N"; FAILS=$((FAILS + 1))
  fi
else
  echo "${B}Programm in den Container kopieren (Stand deines Arbeitsordners)${N}"
  docker exec "$NAME" install -d -o pi -g pi /home/pi/session-harbor
  ( cd "$APPDIR" && git ls-files -z --cached --others --exclude-standard | tar --null -T - -cf - ) | docker exec -i -u pi "$NAME" tar -x -C /home/pi/session-harbor

  echo "${B}Setup ausführen (setup.sh $SETUP_ARGS)${N}"
  if ! px bash -c "cd ~/session-harbor && ./scripts/setup.sh $SETUP_ARGS" 2>&1 | sed 's/^/    /'; then
    printf '  %s✗%s setup.sh ist mit einem Fehler beendet worden (Ausgabe oben)\n' "$R" "$N"; FAILS=$((FAILS + 1))
  fi
fi

echo "${B}Prüfen${N}"
IP="$(px hostname -I | awk '{print $1}')"
URL="http://$IP:3100"
getc() { px curl -fsS --max-time 10 "$@"; }
check "Dienst läuft" px systemctl --user is-active --quiet session-harbor
check "Gesundheitsprüfung antwortet" getc "$URL/api/health"
check "Ersteinrichtung ist angeboten" bash -c "$(declare -f px getc); NAME='$NAME'; getc '$URL/api/auth/config' | grep -q '\"setupRequired\":true'"
CODE="$(px cat /home/pi/session-harbor/data/setup-code 2>/dev/null || true)"
check "Einrichtungscode liegt in data/setup-code" test -n "$CODE"
check "Falscher Code wird abgelehnt (401)" bash -c "$(declare -f px); NAME='$NAME'; [ \"\$(px curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -H 'Origin: $URL' -d '{\"code\":\"AAAAA-AAAAA\",\"username\":\"tester\",\"password\":\"ein-langes-passwort\"}' $URL/api/auth/setup)\" = 401 ]"
check "Richtiger Code legt den Benutzer an" bash -c "$(declare -f px); NAME='$NAME'; px curl -fsS -X POST -H 'content-type: application/json' -H 'Origin: $URL' -d '{\"code\":\"$CODE\",\"username\":\"tester\",\"password\":\"ein-langes-passwort\"}' $URL/api/auth/setup | grep -q tester"
check "Danach ist keine Einrichtung mehr offen" bash -c "$(declare -f px getc); NAME='$NAME'; getc '$URL/api/auth/config' | grep -q '\"setupRequired\":false'"
check "Code-Datei ist gelöscht" bash -c "$(declare -f px); NAME='$NAME'; ! px test -e /home/pi/session-harbor/data/setup-code"
check "doctor meldet keine Probleme (der fehlende Claude-Login ist nur ein Hinweis)" px bash -c 'cd ~/session-harbor && ./scripts/doctor.sh'
check "Linger ist aktiviert" bash -c "$(declare -f px); NAME='$NAME'; [ \"\$(px loginctl show-user pi -p Linger --value)\" = yes ]"
check "Claude Code ist installiert (~/.local/bin/claude)" px bash -c '~/.local/bin/claude --version'
check "doctor sagt, dass der Claude-Login noch fehlt (Hinweis, kein Fehler)" bash -c "$(declare -f px); NAME='$NAME'; px bash -c 'cd ~/session-harbor && ./scripts/doctor.sh' | grep -q 'Nicht bei Claude angemeldet'"
echo "${B}Setup ein zweites Mal ausführen (muss verlaufen, ohne etwas zu zerstören)${N}"
check "Zweiter Lauf geht durch" px bash -c "cd ~/session-harbor && ./scripts/setup.sh $SETUP_ARGS"
check "Konfiguration enthält INSECURE_HTTP=1 (gewählt mit --http)" px grep -qx 'INSECURE_HTTP=1' /home/pi/.config/session-harbor.env
check "Anmeldung setzt ein Cookie ohne Secure (sonst speichert der Browser es über http nicht)" bash -c "$(declare -f px); NAME='$NAME'; H=\"\$(px curl -si -X POST -H 'content-type: application/json' -H 'Origin: $URL' -d '{\"username\":\"tester\",\"password\":\"ein-langes-passwort\"}' $URL/api/auth/login)\"; echo \"\$H\" | grep -qi '^set-cookie: sid=' && ! echo \"\$H\" | grep -i '^set-cookie:' | grep -qi secure"
check "Benutzer ist noch da (Anmeldung geht)" bash -c "$(declare -f px); NAME='$NAME'; px curl -fsS -X POST -H 'content-type: application/json' -H 'Origin: $URL' -d '{\"username\":\"tester\",\"password\":\"ein-langes-passwort\"}' $URL/api/auth/login | grep -q tester"

echo
if [ "$FAILS" -eq 0 ]; then echo "${G}${B}Alles in Ordnung.${N}"; else echo "${R}${B}$FAILS Prüfung(en) fehlgeschlagen.${N} Mit --keep bleibt der Container zum Nachsehen."; fi
exit "$FAILS"
