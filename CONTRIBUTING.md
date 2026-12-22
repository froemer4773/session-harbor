# Mitmachen

Fehlermeldungen, Ideen und Verbesserungen sind willkommen.

- **Fehler und Wünsche:** als Issue, mit der Version, dem System (Distribution, Node-, tmux-Version) und – wenn möglich – den Schritten zum Nachstellen und dem Log (`journalctl --user -u tmux-manager`). **Bitte keine Zugangsdaten, Schlüssel, Hostnamen oder Adressen in Issues posten.**
- **Sicherheitslücken:** nicht öffentlich, siehe [SECURITY.md](SECURITY.md).
- **Code:** Vor größeren Änderungen bitte zuerst ein Issue. Regeln für den Code stehen in [CLAUDE.md](CLAUDE.md), der Aufbau in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md). Vor dem Pull Request müssen `npm run check`, `npm test` und `npm run build` fehlerfrei laufen (Node ≥ 22). Tests nutzen Attrappen und starten nie echtes tmux oder ssh.
- **Sprache:** Oberfläche, Kommentare und Doku sind deutsch. Issues und Pull Requests sind auf Deutsch oder Englisch möglich.

## Entwickeln

Entwickelt werden kann auch unter Windows, ausgeführt wird auf einem Linux-Rechner. tmux und node-pty gibt es unter Windows nicht, Tests nutzen Attrappen. Vite 7 und Vitest 5 brauchen Node ab 22.12. Echte SSH-Verbindungen gibt es nur auf dem Pi, in Tests ersetzt eine Attrappe `ssh`. Bei jedem Push prüft GitHub Actions Typen, Tests und Build (`.github/workflows/ci.yml`).

```bash
npm install
npm run check      # Typprüfung beider Pakete
npm test           # Vitest im Server
npm run build
npm audit          # sollte 0 Schwachstellen melden
npm run dev -w server   # und in einem zweiten Terminal:
npm run dev -w web      # Vite leitet /api an Port 3100 weiter
```

Bilder für diese README neu aufnehmen (nach Änderungen an der Oberfläche): `npm run build`, dann den Demo-Server mit erfundenen Daten starten (`cd server && npx tsx ../scripts/screenshots/demo-server.mts`) und in einem zweiten Terminal `node scripts/screenshots/take.mjs`. Dafür braucht es `playwright-core` und ein Chromium (Hinweise im Kopf von `take.mjs`).

Installation testen (braucht Docker): `./scripts/test-install.sh` startet ein frisches Debian 12 mit systemd in einem Wegwerf-Container, führt dort `setup.sh` aus und prüft Dienst, Ersteinrichtung im Browser, `doctor` und einen zweiten Lauf (Download rund 500 MB, einige Minuten, auf dem Rechner bleibt nichts zurück). Mit `--github` testet er den ganzen Weg wie ein neuer Benutzer: Einzeiler aus der README, Programm per `git clone` von GitHub (prüft den gepushten Stand von `main`); mit `--keep` bleibt der Container zum Nachsehen.

Nur auf dem Pi prüfbar (echtes tmux und node-pty):

```bash
npm run tmux-check -w server       # tmux-Treiber mit Wegwerf-Session
npm run pty-check -w server        # node-pty und tmux attach
npm run terminal-check -w server   # Terminal-Start wie in der App
npm run ssh-check -w server -- BENUTZER ADRESSE [PORT]   # echter SSH-Weg zu einem Fremdhost (Fingerabdruck, Anmeldetest)
```

Zeilenenden sind über `.gitattributes` auf LF festgelegt, auch unter Windows (wichtig für die Skripte auf dem Pi).

## Lizenz von Beiträgen

Das Projekt steht unter der [PolyForm Shield License 1.0.0](LICENSE). Mit einem Pull Request erklärst du, dass du die Rechte an deinem Beitrag hast und ihn unter dieser Lizenz zur Verfügung stellst. Du räumst dem Lizenzgeber außerdem das Recht ein, ihn auch unter späteren oder anderen Lizenzen des Projekts zu veröffentlichen (damit sich die Lizenz später ändern lässt, ohne alle Beitragenden einzeln fragen zu müssen). Wenn du damit nicht einverstanden bist, reiche den Beitrag bitte nicht ein.

*Hinweis für den Betreiber: Dieser Absatz ist ein Entwurf und keine Rechtsberatung. Vor einer breiten Öffnung für Beiträge sollte er geprüft werden.*
