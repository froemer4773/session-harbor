# Änderungen

Alle nennenswerten Änderungen an SessionHarbor, neueste zuerst. Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/).

Versionsschema: `MAJOR.MINOR.PATCH`. MAJOR und MINOR werden von Hand erhöht, PATCH ist die Anzahl der Commits auf `main` (`git rev-list --count HEAD`) zum Zeitpunkt der Änderung. Die Versionen unten sind nachträglich aus der Git-Historie berechnet; `1.1.31` ist also der Stand von Commit Nummer 31.

## [1.1.47] – 2026-12-22

### Hinzugefügt
- SessionHarbor ist als Web-App installierbar (PWA): Manifest und Symbole (192, 512 und maskable), damit Chrome am Desktop und am Handy „App installieren“ anbietet und die App in einem eigenen Fenster bzw. vom Startbildschirm öffnet. In den Einstellungen gibt es die Karte „Als App installieren“ mit einem Knopf, sobald der Browser die Installation anbietet. Installieren geht nur über HTTPS. Es gibt bewusst keinen Service Worker und keinen Offline-Betrieb, damit nach einem Deploy nie alte Dateien ausgeliefert werden. (#9)

## [1.1.43] – 2026-12-22

### Hinzugefügt
- `CHANGELOG.md` mit rückwirkend berechneten Versionen und GitHub-Releases. (#6)
- Versionsnummer `MAJOR.MINOR.PATCH` (PATCH = Anzahl der Commits). Sie steht unten in der Seitenleiste und in den Einstellungen in der Karte „Über SessionHarbor“ (mit Commit und Build-Datum). Ist die Version auf dem Server nach einem Deploy neuer als die der geladenen Seite, erscheint der Hinweis „Neu laden“. `GET /api/version` liefert sie hinter der Anmeldung. (#7)

### Geändert
- `setup.sh` klont mit vollem Verlauf (vorher `--depth 1`), und `deploy.sh` holt den Verlauf eines älteren flachen Klons nach, weil sonst die Commit-Anzahl nicht bekannt ist. (#7)

## [1.1.39] – 2026-12-22

### Geändert
- Das Plus-Zeichen neben „Claude Code“ in der linken Navigation ist entfernt. Neue Sessions legt man im Reiter „Claude Code Sessions“ eines Hosts an, am Handy über „+ Neu“. (#5)

## [1.1.37] – 2026-12-22

### Hinzugefügt
- Sessions lassen sich in der App umbenennen. Das ändert nur den Anzeigenamen (Navigation, Liste, Terminal-Kopf, Suche); der tmux-Name und der Remote-Name in Claude Code bleiben. Der Anzeigename steht auch in der Sicherung. (#4)
- „Trennen“ im Terminal einer Claude Code Session und in der Host-Shell. Die Verbindung wird geschlossen und nicht von selbst wieder aufgebaut. Bei einer Session läuft tmux weiter, bei der Host-Shell wird die Shell beendet. (#4)

## [1.1.35] – 2026-12-22

### Behoben
- Fehlermeldungen bei einem ausgefallenen Fremdhost enthielten deutsche Wortstücke mitten in englischen Texten. (#3)

## [1.1.33] – 2026-12-22

### Geändert
- Dienst und Konfigurationsdatei heißen `session-harbor` (`session-harbor.service`, `~/.config/session-harbor.env`). `scripts/install.sh` stellt einen älteren Dienst `tmux-manager` und die alte Konfigurationsdatei beim nächsten Deploy selbst um. Datenbankdatei und Sicherungsformat behalten aus Altgründen den Namen `tmux-manager`. (#2)

## [1.1.31] – 2026-12-22

### Hinzugefügt
- Die Oberfläche ist zweisprachig: Englisch (Voreinstellung) und Deutsch. Die Browsersprache wird übernommen, umgeschaltet wird auf der Anmeldeseite und im Profil, die Auswahl bleibt im Browser. (#1)

### Geändert
- Serverfehler kommen als `{error, code, params?}` und werden im Browser übersetzt. Neue Texte gehören in beide Wörterbücher unter `web/src/locales/`; Tests prüfen, dass nichts fehlt. (#1)

## [1.0.16] – 2026-12-22

### Geändert
- README: Abgrenzung zu Remote Control, Claude Desktop, Happy, CloudCLI und tmux/SSH, Screenshots der Oberfläche, Entwicklungsabschnitt als Kurzfassung (Details in `CONTRIBUTING.md`).

### Behoben
- `setup.sh`: Optionen gehen beim Neustart aus dem Klon nicht mehr verloren, der Einzeiler fragt wieder richtig nach.

## [1.0.9] – 2026-12-22

### Hinzugefügt
- Betrieb ohne HTTPS im Heimnetz ist wählbar (`INSECURE_HTTP=1`), `setup.sh` fragt danach.

### Behoben
- Die Reiterleiste der Host-Seite verschwand auf „Details“.

## [1.0.7] – 2026-12-21

### Hinzugefügt
- Seitenleiste mit Symbolen, einklappbar auf eine schmale Leiste.
- `setup.sh` kann Claude Code nach Rückfrage installieren (`--install-claude`); Installationstest im Docker-Container.

## [1.0.4] – 2026-12-21

### Hinzugefügt
- Einfachere Installation: `setup.sh`, `doctor.sh`, Ersteinrichtung im Browser mit Einrichtungscode, README-Schnellstart.

## [1.0.3] – 2026-12-21

### Hinzugefügt
- Logo: README-Bild, App-Icon in der Navigation, Favicon und Startbildschirm-Symbol.

## [1.0.2] – 2026-12-21

### Geändert
- Sicherheit: Sperre je Benutzer und vorgemerkt, Proxy-Vertrauen konfigurierbar, erneute Bestätigung bei Änderungen an Hosts.

## [1.0.1] – 2026-12-21

Erster öffentlicher Stand. Funktionsumfang:

- Claude Code Sessions (`claude --remote-control`, laufen in tmux) anlegen, starten, stoppen, neu starten und löschen; Autostart beim Start der App, Fortsetzen nach einem Neustart, vorhandene Projekte übernehmen.
- Terminal im Browser (xterm.js, WebSocket) am Desktop und am Handy, mit Tastenleiste.
- Anmeldung mit Passwort und Passkey; die Anmeldeart ist auf dem Host umschaltbar.
- Weitere Linux-Hosts per SSH: Shell und Claude Code Sessions; die App ist nicht an einen Host gebunden.
- Host-Anzeige (tmux, Claude Code, Anmeldestatus), Sicherung als Datei (Export/Import).
