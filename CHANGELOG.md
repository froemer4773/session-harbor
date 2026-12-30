# Änderungen

**Deutsch** · [English](CHANGELOG.en.md)

Alle nennenswerten Änderungen an SessionHarbor, neueste zuerst. Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/).

Versionsschema: `MAJOR.MINOR.PATCH`. MAJOR und MINOR werden von Hand erhöht, PATCH ist die Anzahl der Commits auf `main` (`git rev-list --count HEAD`) zum Zeitpunkt der Änderung. Die Versionen unten sind nachträglich aus der Git-Historie berechnet; `1.1.31` ist also der Stand von Commit Nummer 31.

## [1.1.178] – 2026-12-30

### Neu
- **Installation mit Docker:** SessionHarbor gibt es zusätzlich als Image (`compose.yaml`), als Schaltzentrale ohne Claude Code und ohne lokale Sessions. Die Installation per `setup.sh` bleibt unverändert.

### Behoben
- Die Abhängigkeit `minimatch` ist aktualisiert (mögliche CPU-Überlastung, GHSA-p9q2-3w37-w9wr).

## [1.1.174] – 2026-12-28

### Neu
- **Dateien in der Shell:** Der Reiter „Shell“ jedes Hosts hat jetzt den Knopf „Dateien“ mit demselben Datei-Explorer wie bei den Claude Code Sessions. Er startet im Home-Ordner und reicht bis `/`, mit den Rechten des Benutzers (ohne `sudo`). Jeder Zugriff verlangt die Bestätigung der Shell (gilt 5 Minuten).

### Behoben
- Dateien, die ihre Größe mit 0 melden, obwohl sie Inhalt haben (z. B. unter `/proc`), kommen beim Herunterladen nicht mehr still als leere Datei an, sondern mit Fehlermeldung.

## [1.1.167] – 2026-12-25

### Behoben
- Bricht die Verbindung ab, erscheint jetzt „Keine Verbindung zum Server.“ beim Laden und Entfernen von Passkeys, bei der Ersteinrichtung und beim Entfernen eines Hosts. Beim Starten einer Claude Code Session im Terminal zeigt die Anzeige den fehlenden Anschluss, statt dass der Knopf ohne Wirkung bleibt. Vorher blieb die Passkey-Liste auf „lade …“, und die anderen Knöpfe taten nichts.

## [1.1.166] – 2026-12-25

### Behoben
- Bricht die Verbindung beim Anlegen, Starten, Stoppen, Umbenennen oder Löschen einer Claude Code Session, bei der Anmeldung oder beim Abmelden ab, erscheint jetzt „Keine Verbindung zum Server.“. Vorher blieb der Knopf „Anlegen“ gesperrt, die Anmeldeseite blieb stumm und „Abmelden“ tat nichts.

## [1.1.165] – 2026-12-25

### Behoben
- Die Hostzeile zeigt bei unbekanntem Stand der Sessions (Liste noch nicht geladen oder Fremdhost antwortet nicht) ein gedämpftes „?“ statt „0“.
- Die Hostzeile fragt jeden Host höchstens einmal zugleich ab; ein hängender Fremdhost stapelt keine SSH-Aufrufe mehr, und eine ältere Antwort überschreibt keine neuere.

### Geändert
- Entwicklung: `npm test` erzwingt `NODE_ENV=test` (die WebSocket-Tests scheiterten mit `NODE_ENV=production` in der Shell) und bricht mit Node unter 22.12 mit einer klaren Meldung ab.
- Aufgeräumt: ein ungenutzter Übersetzungstext, doppeltes Lesen des Gerätemodells, die Schlüssel der Chip-Texte sind jetzt typgeprüft.

## [1.1.162] – 2026-12-25

### Geändert
- Die Hostzeile im Dashboard zeigt hinter dem Namen ein Claude-Code-Symbol mit der Zahl der laufenden Sessions und ein Docker-Symbol mit der Zahl der laufenden Container. Darunter stehen statt der Sessionzahl Gerät, Betriebssystem, Kerne und Arbeitsspeicher des Hosts (bei Fremdhosts zusätzlich der SSH-Zugang). Fehlt Claude Code, steht ein gedämpftes „–“; Docker erscheint nur, wenn es nutzbar ist; nicht erreichbare Hosts zeigen „?“. Die Werte werden alle 30 Sekunden aktualisiert.
- Die Host-Prüfung (lokal und per SSH) liefert dafür zusätzlich `hardware` (Modell, Betriebssystem, Kerne, RAM), nur durch Lesen.

## [1.1.161] – 2026-12-25

### Hinzugefügt
- Neue eingebaute Docker-Vorlage „Server-OS (systemd, leer)“: dasselbe Image wie die Pi-OS-Vorlage, aber nur mit SSH und ohne Port 3100.

### Geändert
- Die bisherige Vorlage „Pi OS (systemd)“ heißt jetzt „SessionHarbor (Pi OS, systemd)“ (gleiche Vorlagen-ID, bestehende Container bleiben zugeordnet). Hast du Vorlagen schon gespeichert, erscheint die neue erst nach „Zurücksetzen“.

## [1.1.159] – 2026-12-25

### Hinzugefügt
- Docker-Verwaltung: Der Reiter „Docker“ eines Hosts mit nutzbarem Docker legt Test-Container aus Vorlagen an (eingebaut: „Pi OS (systemd)“ und „Client-Host (nur SSH)“), listet sie mit Status und Ports und stoppt, startet neu und entfernt sie, auf Wunsch samt Image. Die Vorlagen lassen sich in den Einstellungen bearbeiten und zurücksetzen. Ein Einmal-Passwort erscheint nur einmal und wird nicht gespeichert; ein Container mit SSH lässt sich direkt als Host hinzufügen.
- Die App verwaltet nur Container mit ihrer Markierung und prüft sie vor jeder Aktion frisch; fremde Container erscheinen ohne Knöpfe. Zusatzoptionen laufen ohne Shell durch eine Tabelle aller Optionen von `docker run`, gefährliche werden vor dem Start gewarnt.
- Vorlagen speichern und zurücksetzen sowie einen Container starten und entfernen verlangen eine frische Bestätigung.
- `npm run docker-check -w server` prüft den Docker-Treiber auf dem Pi mit einem Wegwerf-Container.

### Geändert
- Die Tastenleiste im Terminal zeigt auf schmalen Handys Strg, Esc und Tab hochkant, damit die Beschriftungen nicht ineinanderlaufen; Pfeile und Enter bleiben waagerecht.

## [1.1.134] – 2026-12-24

### Dokumentation
- Der Abschnitt zu den Sicherheitsprüfungen in README und SECURITY.md ist auf wenige Sätze gekürzt, ohne Einzelheiten zu behobenen Befunden oder zum Umfang der Prüfungen.

## [1.1.132] – 2026-12-24

### Dokumentation
- README und SECURITY.md haben einen Abschnitt zu den durchgeführten Sicherheitsprüfungen (Security-Audit, externer Strix-Test, Claude Code Security Review), mit Ergebnissen und dem, was nicht geprüft wurde.

## [1.1.130] – 2026-12-24

### Sicherheit
Letzte Punkte aus dem Sicherheits-Audit:
- Eine Anmeldung verfällt jetzt nach 7 Tagen ohne Nutzung (bisher fest 14 Tage ab der Anmeldung); die Grenze von 14 Tagen bleibt. Ein offenes Terminal hält die Sitzung am Leben. Sitzungen, die vor dem Update länger als 7 Tage zurückliegen, melden sich einmal ab.
- Host scannen (Fingerabdruck abrufen) und Host löschen verlangen wie Anlegen und Ändern eine frische Bestätigung.

## [1.1.126] – 2026-12-24

### Sicherheit
Weitere Härtung nach dem Sicherheits-Audit und einem externen Prüfbericht:
- Die App setzt jetzt Sicherheits-Kopfzeilen: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` und eine Content-Security-Policy. Antworten unter `/api/` sind `no-store`. Die Einstellung `CSP_MODE` (`enforce`, `report-only`, `off`) schaltet nur die CSP um.
- Sperren und Zähler je Adresse fassen IPv6-Adressen auf ihr /64-Netz zusammen und behandeln IPv4-gemappte Adressen wie IPv4.
- Die Anmelde-Optionen für Passkeys sind auf 30 Anfragen je Adresse und Minute begrenzt.
- Der Start warnt im Log, wenn `TRUSTED_PROXIES` nicht gesetzt ist und die App im Netz lauscht.

## [1.1.120] – 2026-12-24

### Sicherheit
Härtung nach einem Sicherheits-Audit (keine ausnutzbare Schwachstelle gefunden, nur Verfügbarkeit und Stabilität):
- Fremdhost-Ordnerlisten sind begrenzt: höchstens 100 000 Einträge, ein Feld höchstens 8 KiB, die Antwort höchstens 32 MiB. Darüber meldet die App „Dieser Ordner hat zu viele Einträge zum Anzeigen“, statt den Dienst zu blockieren.
- Die Anmeldung prüft höchstens 2 Passwörter gleichzeitig (6 warten, danach 429, ohne als Fehlversuch zu zählen) und lässt höchstens 30 Versuche je Adresse in 15 Minuten zu. Die Sperr-Tabelle wird bereinigt und ist begrenzt.
- Passkey-Anmeldung: höchstens 20 offene Herausforderungen je Adresse und 2000 insgesamt; eine Anmeldung ohne passende Herausforderung zählt nicht in die Sperre.
- Terminals und Shells belegen ihren Platz schon vor dem Warten auf tmux bzw. ssh und geben ihn bei Abbruch sofort frei.
- Der Zwischenspeicher der Host-Prüfung nutzt eine einheitliche Host-Nummer.

## [1.1.111] – 2026-12-24

### Hinzugefügt
- Die Host-Prüfung erkennt Docker, auf dem Pi und auf Fremdhosts. „Nutzbar“ heißt, dass `docker info` mit dem Benutzer der App klappt (Programm da, Dienst läuft, Berechtigung stimmt). Oben beim Host steht „Docker ✓“ bzw. „Docker ✗ nicht nutzbar“ (ohne Docker kein Chip), die Details nennen Version, Pfad und bei Problemen den Grund mit Hinweis (Gruppe `docker`, Dienst starten).
- Hosts mit nutzbarem Docker bekommen den Reiter „Docker“. Er ist vorerst ein leeres Gerüst, die Container-Verwaltung folgt später.

## [1.1.104] – 2026-12-24

### Geändert
- Die Einleitung der Einstellungen nennt jetzt die Palette und die App-Installation statt „folgt später“.

## [1.1.100] – 2026-12-23

### Hinzugefügt
- Alle Schaltflächen im Glas-Look: weiche Fläche mit Innenlicht, größere Rundungen, beim Überfahren Anheben, Aufhellen und Schatten (Hauptschaltfläche leuchtet limettengrün, Löschen und Stoppen sind rot getönt). Auf allen Schaltflächen steht ein Symbol (Öffnen, Starten, Stoppen, Neustart, Dateien, Trennen, Hochladen, Speichern, Abmelden und so weiter). Am Handy zeigen die Kopfzeile von Terminal und Shell sowie „Dateien“ in der Session-Zeile nur das Symbol.
- Seitenleiste: Die Kategorien „Hosts“ und „Claude Code“ haben ein Symbol und einen Pfeil zum Auf- und Zuklappen, ihre Einträge stehen eingerückt mit kleinem Punkt (bei Sessions grün, wenn sie laufen). Eingeklappt bleibt nur ein Symbol je Bereich, ohne Namen von Hosts und Sessions. Ein Klick auf „Hosts“ oder „Claude Code“ klappt die Leiste auf und öffnet die Kategorie.
- Die README, die Architektur, CONTRIBUTING, SECURITY und dieses Changelog gibt es jetzt auch auf Englisch (`*.en.md`, `docs/ARCHITECTURE.en.md`), mit neuen Bildern (deutsch und englisch), unter anderem für den Datei-Explorer. Die Palette ist in der README ausführlich beschrieben (Lieblings-Skills, bewährte Prompts und Befehlszeilen zentral speichern und in jeder Session mit einem Tipp einfügen).

### Geändert
- Die Symbole der App (Favicon, 192er und 512er Symbol, Startbildschirm) haben einen transparenten Hintergrund statt Weiß. Das Maskable-Symbol hat einen dunklen Hintergrund, weil Android bei durchsichtigen Symbolen sonst Weiß dahinterlegt. Die Adressen tragen `?v=N`, damit Browser und installierte Apps die neuen Symbole laden.
- „+ Host hinzufügen“ und „+ Neu“ heißen jetzt „Host hinzufügen“ und „Neu“ (das Plus-Symbol steht davor).

### Behoben
- Die Hinweise der eingeklappten Seitenleiste verschwanden hinter dem Inhalt (Terminal, Karten). Sie liegen jetzt immer ganz oben.
- Am Handy blieb in der Tab-Leiste „Dashboard“ aktiv, wenn man auf einem Host die Claude Code Sessions öffnete. Jetzt leuchtet „Claude Code“.

## [1.1.92] – 2026-12-23

### Hinzugefügt
- Der Datei-Explorer arbeitet auch bei Claude Code Sessions auf Fremdhosts (Liste, Download, Upload, Ordner, Umbenennen, Verschieben, Löschen und ZIP-Download über SSH und `tar`). Der Fremdhost braucht Linux mit GNU-Werkzeugen und `/proc`. (#17)

## [1.1.77] – 2026-12-23

### Geändert
- Im Terminal einer Claude Code Session steht oben „Dateien“ statt „Umbenennen“. Umbenennen liegt in der Session-Liste hinter „⋯“. (#16)

## [1.1.75] – 2026-12-23

### Hinzugefügt
- Datei-Explorer je Claude Code Session: Button „Dateien“ in der Session-Zeile öffnet ein Fenster für den Projektordner (nie darüber hinaus). Ordner durchblättern, Dateien herunter- und hochladen (mehrere, auch per Ziehen), Ordner anlegen, umbenennen, verschieben, löschen, Auswahlen und Ordner als ZIP. Nichts wird stillschweigend überschrieben. Grenzen: `MAX_UPLOAD_BYTES` (200 MB), ZIP 5000 Dateien und 2 GiB, 6 Übertragungen gleichzeitig, 60 s Leerlauf. Beim Reverse Proxy ist `client_max_body_size 200m;` nötig. (#15)

## [1.1.56] – 2026-12-23

### Geändert
- Fenster (Palette, Zwischenablage, Dateien) liegen über der ganzen Seite, auch über der Seitenleiste. (#14)

## [1.1.54] – 2026-12-23

### Hinzugefügt
- Die Palette wird in den Einstellungen gepflegt (hinzufügen, ändern, sortieren, entfernen). Im Terminal einer Session wählt man nur noch aus. (#13)

## [1.1.52] – 2026-12-22

### Hinzugefügt
- Palette mit eigenen Texten für die Claude Code Session: ein Tipp fügt den Text ein (optional mit Enter), zum Beispiel für Installationsbefehle von Skills. Texte liegen unverschlüsselt in der Datenbank, keine Schlüssel oder Passwörter speichern. (#12)
- Am Handy: senkrechtes Wischen blättert im Verlauf (sobald tmux die Maus anfordert), „Einfügen“ und „Text kopieren“ in der Tastenleiste.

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
