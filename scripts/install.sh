#!/usr/bin/env bash
# Einmalige Einrichtung auf dem Pi: systemd-Benutzerdienst anlegen und aktivieren.
# Aufruf im Repo-Ordner: ./scripts/install.sh
set -euo pipefail

APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)" || { echo "node nicht gefunden" >&2; exit 1; }
UNIT_DIR="$HOME/.config/systemd/user"

mkdir -p "$UNIT_DIR"

# Umstellung vom früheren Namen tmux-manager: Konfiguration verschieben, alten Dienst abschalten und entfernen.
# KillMode=process: laufende tmux-Sessions bleiben beim Stoppen bestehen.
OLD_ENV="$HOME/.config/tmux-manager.env"
NEW_ENV="$HOME/.config/session-harbor.env"
if [ -f "$OLD_ENV" ] && [ ! -e "$NEW_ENV" ]; then
  mv "$OLD_ENV" "$NEW_ENV"
  echo "Konfiguration verschoben: $OLD_ENV -> $NEW_ENV" >&2
fi
if [ -f "$UNIT_DIR/tmux-manager.service" ]; then
  systemctl --user disable --now tmux-manager.service 2>/dev/null || true
  rm -f "$UNIT_DIR/tmux-manager.service"
  echo "Alter Dienst tmux-manager entfernt." >&2
fi
sed -e "s|@APPDIR@|$APPDIR|g" -e "s|@NODE@|$NODE|g" \
  "$APPDIR/systemd/session-harbor.service" > "$UNIT_DIR/session-harbor.service"

systemctl --user daemon-reload
systemctl --user enable session-harbor.service
echo "Dienst eingerichtet (Node: $NODE). Als Nächstes: ./scripts/deploy.sh"
echo "Optional: Port/Host in ~/.config/session-harbor.env (PORT=..., HOST=...)"
