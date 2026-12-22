#!/usr/bin/env bash
# SessionHarbor einrichten: prüft den Rechner, installiert Fehlendes (nach Rückfrage), baut die App,
# startet den Dienst und zeigt am Ende, wie du dich anmeldest.
#
# Einzeiler:  curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh | bash
# Im Repo:    ./scripts/setup.sh
# Optionen:   --yes (alle Rückfragen mit Ja, außer der Installation von Claude Code), --lan (auch von anderen Geräten im Netz erreichbar),
#             --http (mit --lan: reiner Heimnetzbetrieb ohne HTTPS, setzt INSECURE_HTTP=1; ohne diese Option verlangt die Anmeldung HTTPS),
#             --install-claude (Claude Code ohne Rückfrage installieren), --port N,
#             --dry-run (nur anzeigen, was passieren würde)
set -euo pipefail

# Das ganze Skript steht in main(), das erst ganz unten aufgerufen wird. So liest bash es bei „curl … | bash“ vollständig
# ein, bevor es etwas ausführt. Sonst würde bash nach dem Umschalten der Eingabe auf das Terminal (exec </dev/tty, siehe
# unten) den Rest des Skripts von der Tastatur lesen, und deine Antworten würden als Befehle laufen.
main() {

REPO_URL="${SESSION_HARBOR_REPO:-https://github.com/froemer4773/session-harbor.git}"
TARGET="${SESSION_HARBOR_DIR:-$HOME/session-harbor}"
NVM_VERSION="v0.40.1"

ARGS=("$@")   # die Schleife unten verbraucht $@, der Neustart aus dem Klon braucht die Optionen noch
YES=0; LAN=""; HTTP_ONLY=0; PORT_ARG=""; DRY=0; INSTALL_CLAUDE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y) YES=1 ;;
    --lan) LAN=1 ;;
    --http) HTTP_ONLY=1 ;;
    --install-claude) INSTALL_CLAUDE=1 ;;
    --port) PORT_ARG="${2:?--port braucht eine Zahl}"; shift ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,11p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unbekannte Option: $1 (siehe --help)" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; B=$'\e[1m'; N=$'\e[0m'; else G=""; R=""; Y=""; B=""; N=""; fi
say()  { printf '%s\n' "$*"; }
step() { printf '\n%s== %s%s\n' "$B" "$*" "$N"; }
good() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
note() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
run()  { if [ "$DRY" = 1 ]; then printf '  [Probelauf] %s\n' "$*"; else "$@"; fi; }

# Bei „curl … | bash“ ist stdin die Pipe: Rückfragen laufen dann über das Terminal.
if [ ! -t 0 ] && [ "$YES" = 0 ]; then
  if [ -r /dev/tty ]; then exec </dev/tty; else die "Keine Rückfragen möglich (kein Terminal). Starte mit --yes, wenn alles ohne Nachfrage laufen soll."; fi
fi
# Ja/Nein-Frage; Vorgabe als zweites Argument (j oder n).
ask() {
  [ "$YES" = 1 ] && return 0
  local def="${2:-j}" hint="[J/n]" a
  [ "$def" = n ] && hint="[j/N]"
  read -r -p "  $1 $hint " a || a=""
  a="${a:-$def}"
  case "$a" in j|J|y|Y|ja|Ja|yes) return 0 ;; *) return 1 ;; esac
}

[ "$(id -u)" = 0 ] && die "Bitte nicht als root starten. SessionHarbor läuft als normaler Benutzer."
[ "$(uname -s)" = Linux ] || die "SessionHarbor läuft nur auf Linux."

say "${B}SessionHarbor einrichten${N}"
say "Das Skript prüft deinen Rechner, installiert Fehlendes (nach Rückfrage) und startet die App."
[ "$DRY" = 1 ] && note "Probelauf: es wird nichts verändert."

# --- 0. Repository: außerhalb des Ordners erst herunterladen ---------------------------------
SELF_DIR=""
[ -f "${BASH_SOURCE[0]:-}" ] && SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "$SELF_DIR" ] && [ -f "$SELF_DIR/../package.json" ] && [ -f "$SELF_DIR/doctor.sh" ]; then
  APPDIR="$(cd "$SELF_DIR/.." && pwd)"
else
  step "Programm herunterladen"
  if ! have git; then
    have apt-get || die "git fehlt. Bitte installieren und das Skript erneut starten."
    ask "git fehlt. Jetzt mit sudo installieren?" j || die "Ohne git geht es nicht."
    run sudo apt-get update -qq && run sudo apt-get install -y -qq git >/dev/null
  fi
  if [ -d "$TARGET/.git" ]; then
    good "$TARGET gibt es schon, wird aktualisiert"
    run git -C "$TARGET" pull --ff-only
  else
    # Voller Verlauf: die Versionsnummer zählt die Commits (scripts/version.mjs).
    run git clone "$REPO_URL" "$TARGET"
  fi
  [ "$DRY" = 1 ] && { note "Probelauf endet hier (das Repository wäre jetzt in $TARGET)."; exit 0; }
  exec bash "$TARGET/scripts/setup.sh" ${ARGS[@]+"${ARGS[@]}"}
fi
cd "$APPDIR"

# --- 1. Pakete -------------------------------------------------------------------------------
step "1/5  Voraussetzungen prüfen"
PKGS=()
have tmux    || PKGS+=(tmux)
have git     || PKGS+=(git)
have curl    || PKGS+=(curl)
have python3 || PKGS+=(python3)
{ have make && have g++; } || PKGS+=(build-essential)
if [ ${#PKGS[@]} -gt 0 ]; then
  note "Es fehlt: ${PKGS[*]}"
  if have apt-get && have sudo; then
    if ask "Jetzt mit sudo installieren (apt)?" j; then
      run sudo apt-get update -qq
      run sudo apt-get install -y -qq "${PKGS[@]}" >/dev/null
    else
      die "Bitte selbst installieren: sudo apt install ${PKGS[*]}"
    fi
  else
    die "Bitte mit dem Paketmanager deiner Distribution installieren: ${PKGS[*]} (das Skript kennt nur Debian/Ubuntu mit apt und sudo)."
  fi
else
  good "tmux, git, curl, python3 und Build-Werkzeuge sind da"
fi

# --- 2. Node ---------------------------------------------------------------------------------
node_ok() { have node && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)'; }
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# nvm ist nicht für „set -e“ und „set -u“ geschrieben: beim Laden und Benutzen beides abschalten.
[ -s "$NVM_DIR/nvm.sh" ] && { set +eu; . "$NVM_DIR/nvm.sh" >/dev/null 2>&1; nvm use >/dev/null 2>&1; set -eu; }
if node_ok; then
  good "Node.js $(node -v)"
else
  note "Node.js ab 22.12 fehlt (gefunden: $(have node && node -v || echo keins))"
  ask "Node.js 22 jetzt über nvm in deinem Benutzerordner installieren?" j || die "Bitte Node.js 22 installieren (https://nodejs.org) und das Skript erneut starten."
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    if [ "$DRY" = 1 ]; then say "  [Probelauf] nvm $NVM_VERSION installieren"; else curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" | bash; fi
  fi
  if [ "$DRY" = 0 ]; then
    set +eu; . "$NVM_DIR/nvm.sh"; nvm install; nvm use; set -eu
    node_ok || die "Node.js konnte nicht eingerichtet werden."
    good "Node.js $(node -v)"
  fi
fi

# --- 3. Dienst im Hintergrund ----------------------------------------------------------------
step "2/5  Dienst auch ohne Anmeldung (Linger)"
if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ]; then
  good "Linger ist an"
else
  note "Damit die App nach einem Neustart des Rechners von allein startet, muss „Linger“ an sein."
  if ask "Jetzt aktivieren?" j; then
    run loginctl enable-linger "$(id -un)" 2>/dev/null || run sudo loginctl enable-linger "$(id -un)" || note "Nicht gelungen. Später selbst: sudo loginctl enable-linger $(id -un)"
  else
    note "Übersprungen. Später: sudo loginctl enable-linger $(id -un)"
  fi
fi

# --- 4. Claude Code --------------------------------------------------------------------------
step "3/5  Claude Code"
CLAUDE_URL="https://claude.ai/install.sh"
find_claude() { CLAUDE="$HOME/.local/bin/claude"; [ -x "$CLAUDE" ] || CLAUDE="$(command -v claude || true)"; }
find_claude
if [ -z "$CLAUDE" ] || [ ! -x "$CLAUDE" ]; then
  note "Claude Code ist nicht installiert. Ohne Claude Code startet SessionHarbor, es gibt aber keine Claude Code Sessions."
  say "      Anthropic bietet dafür ein Installationsskript an: curl -fsSL $CLAUDE_URL | bash"
  say "      (Das führt ein Skript von Anthropic aus. Sieh es dir vorher an, wenn du möchtest: $CLAUDE_URL)"
  # Mit --yes allein wird das Skript eines Dritten nicht ausgeführt, dafür braucht es --install-claude oder ein „Ja“.
  if [ "$INSTALL_CLAUDE" = 1 ] || { [ "$YES" = 0 ] && ask "Claude Code jetzt mit dem Skript von Anthropic installieren?" j; }; then
    if [ "$DRY" = 1 ]; then say "  [Probelauf] curl -fsSL $CLAUDE_URL | bash"
    else
      curl -fsSL "$CLAUDE_URL" | bash || note "Die Installation von Claude Code ist fehlgeschlagen. Siehe die Anleitung: https://code.claude.com/docs"
      find_claude
    fi
  else
    say "      Übersprungen. Später installieren (Anleitung: https://code.claude.com/docs), danach: claude auth login"
  fi
fi
CLAUDE_LOGIN=1
if [ -n "$CLAUDE" ] && [ -x "$CLAUDE" ]; then
  good "Claude Code gefunden: $CLAUDE ($("$CLAUDE" --version 2>/dev/null </dev/null | head -1))"
  if timeout 10 "$CLAUDE" auth status --json </dev/null 2>/dev/null | grep -Eq '"loggedIn"[[:space:]]*:[[:space:]]*true'; then good "Bei Claude angemeldet"
  else CLAUDE_LOGIN=0; note "Noch nicht bei Claude angemeldet. Das geht nur auf diesem Rechner, am Ende steht der Befehl."; fi
fi

# --- 5. Konfiguration ------------------------------------------------------------------------
step "4/5  Konfiguration"
ENV_FILE="$HOME/.config/session-harbor.env"
# Frühere Installationen nannten die Datei tmux-manager.env.
if [ -f "$HOME/.config/tmux-manager.env" ] && [ ! -e "$ENV_FILE" ] && [ "$DRY" != 1 ]; then mv "$HOME/.config/tmux-manager.env" "$ENV_FILE"; fi
PORT="${PORT_ARG:-3100}"
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [ -f "$ENV_FILE" ]; then
  good "Vorhandene Konfiguration bleibt unverändert ($ENV_FILE)"
  if [ "$HTTP_ONLY" = 1 ] && ! grep -q '^INSECURE_HTTP=1' "$ENV_FILE"; then
    note "--http wirkt nur bei neuer Konfiguration. Für HTTP im Heimnetz die Zeile INSECURE_HTTP=1 selbst in $ENV_FILE eintragen und neu starten."
  fi
else
  HOSTADDR=127.0.0.1
  if [ -z "$LAN" ] && [ -n "$LAN_IP" ]; then
    say "  Standardmäßig ist die App nur auf diesem Rechner erreichbar (sicherste Einstellung)."
    ask "Soll sie auch von anderen Geräten im Netzwerk erreichbar sein (z. B. vom Handy)?" n && LAN=1
  fi
  INSECURE=0
  if [ -n "$LAN" ]; then
    [ -n "$LAN_IP" ] || die "Die Netzwerkadresse dieses Rechners wurde nicht gefunden."
    HOSTADDR="$LAN_IP"
    if [ "$HTTP_ONLY" = 1 ]; then
      INSECURE=1
    elif [ "$YES" = 0 ]; then
      say
      say "  Die Anmeldung verlangt standardmäßig HTTPS: Browser speichern das Sitzungs-Cookie über einfaches http:// nur auf diesem Rechner (localhost)."
      say "  Von anderen Geräten gibt es dann zwei Wege:"
      say "    1. HTTPS: ein Reverse Proxy davor (siehe README). Sicher, auch von außen. Das ist die Vorgabe."
      say "    2. Nur HTTP im Heimnetz, ohne Proxy. ${Y}Achtung:${N} Passwort und Sitzung laufen unverschlüsselt durch dein Netz,"
      say "       und Passkeys gehen so nicht. Nur in einem vertrauten Heimnetz, nie aus dem Internet erreichbar machen."
      ask "Nur HTTP im Heimnetz verwenden (INSECURE_HTTP=1)?" n && INSECURE=1
    fi
    if [ "$INSECURE" = 1 ]; then
      note "HTTP ohne Verschlüsselung gewählt. Nur im vertrauten Heimnetz verwenden, nie aus dem Internet erreichbar machen."
    else
      note "Mit HTTPS-Pflicht: von anderen Geräten brauchst du einen Reverse Proxy mit HTTPS (siehe README). Nur HTTP im Heimnetz: ./scripts/setup.sh --lan --http"
    fi
  fi
  INSECURE_NOTE=""; [ "$INSECURE" = 1 ] && INSECURE_NOTE=" INSECURE_HTTP=1"
  if [ "$DRY" = 1 ]; then say "  [Probelauf] $ENV_FILE schreiben: HOST=$HOSTADDR PORT=$PORT${INSECURE_NOTE}"
  else
    mkdir -p "$(dirname "$ENV_FILE")"
    printf 'HOST=%s\nPORT=%s\n' "$HOSTADDR" "$PORT" > "$ENV_FILE"
    [ "$INSECURE" = 1 ] && printf 'INSECURE_HTTP=1\n' >> "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    good "Konfiguration geschrieben: HOST=$HOSTADDR, PORT=$PORT${INSECURE_NOTE}"
  fi
fi

# --- 6. Bauen und starten --------------------------------------------------------------------
step "5/5  Installieren und starten (das dauert beim ersten Mal einige Minuten)"
run ./scripts/install.sh >/dev/null
DEPLOY_PULLED=1 run ./scripts/deploy.sh

# --- Ergebnis --------------------------------------------------------------------------------
[ "$DRY" = 1 ] && { say; note "Probelauf beendet, nichts wurde verändert."; exit 0; }
set -a; [ -f "$ENV_FILE" ] && . "$ENV_FILE"; set +a
HOSTADDR="${HOST:-127.0.0.1}"; PORT="${PORT:-3100}"; DATA="${DATA_DIR:-$APPDIR/data}"
HTTP_MODE=0; [ "${INSECURE_HTTP:-}" = 1 ] && HTTP_MODE=1
SHOWN="$HOSTADDR"; [ "$SHOWN" = 0.0.0.0 ] && SHOWN="${LAN_IP:-127.0.0.1}"
for _ in $(seq 1 20); do [ -f "$DATA/setup-code" ] && break; sleep 1; done

say
say "${G}${B}Fertig.${N} SessionHarbor läuft."
say
if [ "$SHOWN" != 127.0.0.1 ] && [ "$HTTP_MODE" = 0 ]; then
  say "  Adresse:  ${B}http://$SHOWN:$PORT${N}   (nur hinter einem Reverse Proxy mit HTTPS, siehe README)"
  say "  ${Y}!${N} Die Anmeldung verlangt HTTPS. Über http://$SHOWN:$PORT wirst du nach der Einrichtung nicht angemeldet bleiben."
else
  say "  Adresse:  ${B}http://$SHOWN:$PORT${N}"
fi
[ "$HTTP_MODE" = 1 ] && say "  ${Y}!${N} Betrieb ohne HTTPS (INSECURE_HTTP=1): nur im vertrauten Heimnetz verwenden, Passkeys gehen so nicht."
if [ -f "$DATA/setup-code" ]; then
  say "  Einrichtungscode:  ${B}$(cat "$DATA/setup-code")${N}"
  say
  say "  1. Öffne die Adresse im Browser."
  say "  2. Gib den Einrichtungscode ein und lege deinen Zugang an."
  NEXT=3
  if [ "$HTTP_MODE" = 0 ]; then say "  3. Lege im Profil einen Passkey an (Anmeldung ohne Passwort)."; NEXT=4; fi
  if [ -n "${CLAUDE:-}" ] && [ -x "$CLAUDE" ] && [ "$CLAUDE_LOGIN" = 0 ]; then
    say "  $NEXT. Melde Claude Code auf diesem Rechner an:  ${B}$CLAUDE auth login${N}"
  fi
else
  say "  Es gibt schon einen Benutzer: melde dich mit deinem Zugang an."
fi
if [ "$SHOWN" = 127.0.0.1 ]; then
  say
  say "  Die App ist nur auf diesem Rechner erreichbar. Von einem anderen Gerät per SSH-Tunnel:"
  say "    ssh -L $PORT:127.0.0.1:$PORT $(id -un)@<dieser-Rechner>   und dann http://127.0.0.1:$PORT öffnen"
  say "  Oder in $ENV_FILE die Zeile HOST= ändern (siehe README) und neu starten."
fi
if [ -z "${CLAUDE:-}" ] || [ ! -x "${CLAUDE:-}" ]; then
  say
  say "  ${Y}Claude Code fehlt noch.${N} Installiere es (https://code.claude.com/docs) und melde dich mit  claude auth login  an."
elif [ "$CLAUDE_LOGIN" = 0 ] && [ ! -f "$DATA/setup-code" ]; then
  say
  say "  Claude Code ist noch nicht angemeldet:  ${B}$CLAUDE auth login${N}"
fi
say
say "  Prüfen jederzeit:  npm run doctor      Aktualisieren:  ./scripts/deploy.sh"
}

main "$@"
