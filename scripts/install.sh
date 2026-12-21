#!/usr/bin/env bash
# Einmalige Einrichtung auf dem Pi: systemd-Benutzerdienst anlegen und aktivieren.
# Aufruf im Repo-Ordner: ./scripts/install.sh
set -euo pipefail

APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)" || { echo "node nicht gefunden" >&2; exit 1; }
UNIT_DIR="$HOME/.config/systemd/user"

mkdir -p "$UNIT_DIR"
sed -e "s|@APPDIR@|$APPDIR|g" -e "s|@NODE@|$NODE|g" \
  "$APPDIR/systemd/tmux-manager.service" > "$UNIT_DIR/tmux-manager.service"

systemctl --user daemon-reload
systemctl --user enable tmux-manager.service
echo "Dienst eingerichtet (Node: $NODE). Als Nächstes: ./scripts/deploy.sh"
echo "Optional: Port/Host in ~/.config/tmux-manager.env (PORT=..., HOST=...)"
