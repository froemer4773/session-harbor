# Mitmachen

**Deutsch** · [English](CONTRIBUTING.en.md)

Fehlermeldungen, Ideen und Verbesserungen sind willkommen.

- **Fehler und Wünsche:** als Issue, mit der Version, dem System (Distribution, Node-, tmux-Version) und – wenn möglich – den Schritten zum Nachstellen und dem Log (`journalctl --user -u session-harbor`). **Bitte keine Zugangsdaten, Schlüssel, Hostnamen oder Adressen in Issues posten.**
- **Sicherheitslücken:** nicht öffentlich, siehe [SECURITY.md](SECURITY.md).
- **Code:** Vor größeren Änderungen bitte zuerst ein Issue. Regeln für den Code stehen in [CLAUDE.md](CLAUDE.md), der Aufbau in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md). Vor dem Pull Request müssen `npm run check`, `npm test` und `npm run build` fehlerfrei laufen (Node ≥ 22). Tests nutzen Attrappen und starten nie echtes tmux oder ssh.
- **Sprache:** Die Oberfläche ist zweisprachig (Englisch und Deutsch, neue Texte immer in beiden Wörterbüchern unter `web/src/locales/`). Kommentare und Tests sind deutsch. Die Doku gibt es auf Deutsch und Englisch; wer eine Fassung ändert, ändert die andere mit. Issues und Pull Requests sind auf Deutsch oder Englisch möglich.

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

Bilder für die README neu aufnehmen (nach Änderungen an der Oberfläche): `npm run build`, dann den Demo-Server mit erfundenen Daten starten (`cd server && npx tsx ../scripts/screenshots/demo-server.mts`) und in einem zweiten Terminal `node scripts/screenshots/take.mjs` (ohne Argument entstehen die deutschen Bilder in `docs/images/` und die englischen in `docs/images/en/`; mit `[URL] [de|en]` nur eine Sprache). Dafür braucht es `playwright-core` und ein Chromium (Hinweise im Kopf von `take.mjs`).

Installation testen (braucht Docker): `./scripts/test-install.sh` startet ein frisches Debian 12 mit systemd in einem Wegwerf-Container, führt dort `setup.sh` aus und prüft Dienst, Ersteinrichtung im Browser, `doctor` und einen zweiten Lauf (Download rund 500 MB, einige Minuten, auf dem Rechner bleibt nichts zurück). Mit `--github` testet er den ganzen Weg wie ein neuer Benutzer: Einzeiler aus der README, Programm per `git clone` von GitHub (prüft den gepushten Stand von `main`); mit `--keep` bleibt der Container zum Nachsehen.

Nur auf dem Pi prüfbar (echtes tmux und node-pty):

```bash
npm run tmux-check -w server       # tmux-Treiber mit Wegwerf-Session
npm run pty-check -w server        # node-pty und tmux attach
npm run terminal-check -w server   # Terminal-Start wie in der App
npm run ssh-check -w server -- BENUTZER ADRESSE [PORT]   # echter SSH-Weg zu einem Fremdhost (Fingerabdruck, Anmeldetest)
```

Zeilenenden sind über `.gitattributes` auf LF festgelegt, auch unter Windows (wichtig für die Skripte auf dem Pi).

### Deploy von Windows aus

Für Entwickler, die unter Windows arbeiten und auf einen Pi ausliefern (Terminal auf dem Entwicklungsrechner, nicht auf dem Pi). Ausgeliefert wird nur, was nach GitHub gepusht ist: Der Pi holt per `git pull`.

```powershell
$env:TMUX_PI_HOST = "pi@HOST"        # Benutzer und Name oder Adresse des Pi
.\scripts\deploy.ps1 -Dir session-harbor
```

Das Skript verbindet sich per SSH und ruft auf dem Pi `scripts/deploy.sh` auf. Ohne SSH-Schlüssel fragt es jedes Mal nach dem Passwort. Einmalig einen Schlüssel einrichten:

```powershell
ssh-keygen -t ed25519
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh pi@HOST "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"
```

Hat der Schlüssel eine Passphrase („Enter passphrase for key …“), fragt ssh bei jedem Deploy danach, solange unter Windows kein `ssh-agent` läuft (der Dienst ist standardmäßig deaktiviert). Einmalig einrichten:

```powershell
# PowerShell als Administrator
Set-Service ssh-agent -StartupType Manual
Start-Service ssh-agent
# normale PowerShell, Passphrase einmal eingeben (gilt bis zum Neustart oder Stoppen des Dienstes)
ssh-add $env:USERPROFILE\.ssh\id_ed25519
```

Den Host muss man nicht jedes Mal mit `-PiHost` angeben: `[Environment]::SetEnvironmentVariable("TMUX_PI_HOST", "pi@HOST", "User")` setzt ihn dauerhaft. Das gilt aber erst, wenn das Terminalprogramm (z. B. Windows Terminal) komplett geschlossen und neu gestartet wurde; ein neuer Tab erbt den alten Stand. Im offenen Fenster hilft `$env:TMUX_PI_HOST = "pi@HOST"`.

Danach läuft `deploy.ps1` ohne Abfrage. „pi@HOST's password:“ statt der Passphrase heißt dagegen, dass der öffentliche Schlüssel noch nicht auf dem Pi in `~/.ssh/authorized_keys` steht (siehe oben).

### Typische Stolperfallen

- **Terminal bleibt leer, obwohl „verbunden“ steht:** Das Build-Ziel `es2022` in `web/vite.config.ts` nicht zurückdrehen (Fehler in `@xterm/xterm` 6.0.0, Details in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md)). Zum Eingrenzen hilft `npm run terminal-check -w server` auf dem Pi.

## Lizenz von Beiträgen

Das Projekt steht unter der [PolyForm Shield License 1.0.0](LICENSE). Mit einem Pull Request erklärst du, dass du die Rechte an deinem Beitrag hast und ihn unter dieser Lizenz zur Verfügung stellst. Du räumst dem Lizenzgeber außerdem das Recht ein, ihn auch unter späteren oder anderen Lizenzen des Projekts zu veröffentlichen (damit sich die Lizenz später ändern lässt, ohne alle Beitragenden einzeln fragen zu müssen). Wenn du damit nicht einverstanden bist, reiche den Beitrag bitte nicht ein.

*Hinweis für den Betreiber: Dieser Absatz ist ein Entwurf und keine Rechtsberatung. Vor einer breiten Öffnung für Beiträge sollte er geprüft werden.*
