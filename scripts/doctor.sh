#!/usr/bin/env bash
# Prüft, ob dieser Rechner bereit für SessionHarbor ist, und sagt bei jedem Problem, was zu tun ist.
# Aufruf im Repo-Ordner: ./scripts/doctor.sh   (oder: npm run doctor)
# Option --voraussetzungen: nur die Voraussetzungen prüfen (vor der Installation, wird vom Setup benutzt).
set -uo pipefail

APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
ONLY_PREREQ=0
[ "${1:-}" = "--voraussetzungen" ] && ONLY_PREREQ=1

if [ -t 1 ]; then G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; B=$'\e[1m'; N=$'\e[0m'; else G=""; R=""; Y=""; B=""; N=""; fi
FAILS=0
WARNS=0
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$1"; }
bad()  { printf '  %s✗%s %s\n' "$R" "$N" "$1"; [ -n "${2:-}" ] && printf '      → %s\n' "$2"; FAILS=$((FAILS + 1)); }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$1"; [ -n "${2:-}" ] && printf '      → %s\n' "$2"; WARNS=$((WARNS + 1)); }
head_() { printf '\n%s%s%s\n' "$B" "$1" "$N"; }
have() { command -v "$1" >/dev/null 2>&1; }

# Node-Version wie der Dienst: nvm laden, falls vorhanden (per SSH ohne Login-Shell ist es sonst nicht da).
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
  (cd "$APPDIR" && nvm use >/dev/null 2>&1) && nvm use --silent >/dev/null 2>&1 || true
fi

head_ "System"
if [ "$(uname -s)" = "Linux" ]; then
  . /etc/os-release 2>/dev/null || true
  ok "Linux (${PRETTY_NAME:-unbekannte Distribution}), $(uname -m)"
  case "${ID:-}${ID_LIKE:-}" in
    *debian*|*ubuntu*) ;;
    *) warn "Nicht Debian/Ubuntu: das Setup-Skript kann hier keine Pakete installieren." "Die Voraussetzungen unten selbst mit dem Paketmanager deiner Distribution installieren." ;;
  esac
else
  bad "Kein Linux ($(uname -s))" "SessionHarbor läuft auf Linux (z. B. Raspberry Pi OS, Debian, Ubuntu)."
fi
if [ "$(id -u)" = "0" ]; then
  bad "Als root gestartet" "Bitte als normaler Benutzer ausführen. SessionHarbor braucht keine Root-Rechte."
else
  ok "Benutzer: $(id -un) (kein root)"
fi
if systemctl --user show-environment >/dev/null 2>&1; then
  ok "systemd-Benutzerdienste verfügbar"
else
  bad "systemd-Benutzerdienste nicht erreichbar" "In einer normalen Anmeldung (SSH oder Terminal) ausführen; Voraussetzung ist systemd."
fi
if have loginctl; then
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = "yes" ]; then
    ok "Dienst läuft auch ohne angemeldete Sitzung (Linger an)"
  else
    warn "Linger ist aus: die App startet erst nach deiner Anmeldung und endet beim Abmelden" "sudo loginctl enable-linger $(id -un)"
  fi
fi

head_ "Software"
if have node; then
  v="$(node -p 'process.versions.node')"; major="${v%%.*}"; minor="$(echo "$v" | cut -d. -f2)"
  if [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 12 ]; }; then ok "Node.js $v"
  else bad "Node.js $v ist zu alt (nötig: ab 22.12)" "Mit nvm installieren: nvm install 22   (das Setup-Skript macht das für dich)"; fi
else
  bad "Node.js fehlt" "Das Setup-Skript installiert es über nvm, oder: https://nodejs.org (Version 22)"
fi
have npm && ok "npm $(npm -v 2>/dev/null)" || bad "npm fehlt" "Kommt mit Node.js."
have git && ok "git $(git --version | awk '{print $3}')" || bad "git fehlt" "sudo apt install git"
if have tmux; then ok "tmux $(tmux -V | awk '{print $2}')"; else bad "tmux fehlt" "sudo apt install tmux"; fi
missing=""
for t in make g++ python3; do have "$t" || missing="$missing $t"; done
if [ -z "$missing" ]; then ok "Build-Werkzeuge (make, g++, python3) für das Terminal-Modul"
else bad "Build-Werkzeuge fehlen:$missing" "sudo apt install build-essential python3   (node-pty wird beim Installieren gebaut)"; fi

head_ "Claude Code"
CLAUDE="${CLAUDE_BIN:-}"
[ -z "$CLAUDE" ] && [ -x "$HOME/.local/bin/claude" ] && CLAUDE="$HOME/.local/bin/claude"
[ -z "$CLAUDE" ] && have claude && CLAUDE="$(command -v claude)"
if [ -n "$CLAUDE" ] && [ -x "$CLAUDE" ]; then
  ok "Claude Code gefunden: $CLAUDE ($("$CLAUDE" --version 2>/dev/null | head -1))"
  status="$(timeout 10 "$CLAUDE" auth status --json 2>/dev/null </dev/null || true)"
  if echo "$status" | grep -Eq '"loggedIn"[[:space:]]*:[[:space:]]*true'; then ok "Bei Claude angemeldet"
  else warn "Nicht bei Claude angemeldet (oder nicht prüfbar)" "$CLAUDE auth login"; fi
else
  warn "Claude Code nicht gefunden (Claude Code Sessions starten erst, wenn es installiert ist)" "Installieren nach der Anleitung von Anthropic: https://code.claude.com/docs   (erwartet unter ~/.local/bin/claude, sonst Pfad in der App unter Details → Einstellungen angeben)"
fi

if [ "$ONLY_PREREQ" = "0" ]; then
  head_ "Installation"
  ENV_FILE="$HOME/.config/session-harbor.env"
  PORT=3100; HOSTADDR=127.0.0.1; DATA="$APPDIR/data"
  if [ -f "$ENV_FILE" ]; then
    ok "Konfiguration: $ENV_FILE"
    # shellcheck disable=SC1090
    set -a; . "$ENV_FILE"; set +a
    PORT="${PORT:-3100}"; HOSTADDR="${HOST:-127.0.0.1}"; DATA="${DATA_DIR:-$APPDIR/data}"
  else
    warn "Keine Konfigurationsdatei ($ENV_FILE), es gelten die Vorgaben (nur dieser Rechner, Port 3100)"
  fi
  [ -d "$APPDIR/node_modules" ] && ok "Abhängigkeiten installiert" || bad "Abhängigkeiten fehlen (node_modules)" "./scripts/deploy.sh"
  [ -f "$APPDIR/web/dist/index.html" ] && ok "Oberfläche gebaut" || bad "Oberfläche noch nicht gebaut" "./scripts/deploy.sh"
  if systemctl --user is-active --quiet session-harbor 2>/dev/null; then
    ok "Dienst läuft (systemctl --user status session-harbor)"
    check="$HOSTADDR"; [ "$check" = "0.0.0.0" ] && check=127.0.0.1
    if curl -fsS --max-time 5 "http://$check:$PORT/api/health" >/dev/null 2>&1; then ok "App antwortet unter http://$check:$PORT"
    else bad "Dienst läuft, antwortet aber nicht unter http://$check:$PORT" "journalctl --user -u session-harbor -n 50 --no-pager"; fi
  else
    bad "Dienst läuft nicht" "./scripts/setup.sh  (oder: systemctl --user start session-harbor)"
  fi
  if [ -f "$DATA/setup-code" ]; then
    warn "Die Einrichtung im Browser ist noch offen (noch kein Benutzer)" "Einrichtungscode: $(cat "$DATA/setup-code")"
  fi
fi

echo
if [ "$FAILS" -eq 0 ]; then
  printf '%sAlles bereit.%s' "$G" "$N"; [ "$WARNS" -gt 0 ] && printf ' (%s Hinweis(e) oben)' "$WARNS"; echo
  exit 0
fi
printf '%s%s Problem(e)%s, siehe die mit ✗ markierten Zeilen und die Hinweise darunter.\n' "$R" "$FAILS" "$N"
exit 1
