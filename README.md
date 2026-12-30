<p align="center"><img src="docs/images/logo.png" alt="SessionHarbor" width="360"></p>

# SessionHarbor

**Deutsch** · [English](README.en.md)

**Deine Claude-Code-Sessions im Browser: vom Handy oder von jedem Rechner, unabhängig vom eigenen Arbeitsgerät.**

SessionHarbor ist eine kleine Web-App, die auf einem Linux-Rechner läuft (z. B. einem Raspberry Pi oder einem Server). Sie startet und verwaltet dort **Claude Code Sessions** (`claude --remote-control NAME`, laufen in tmux, also auch weiter, wenn der Browser zu ist) und bietet ein Web-Terminal dafür, am Desktop und am Handy. Dazu kommen eine Shell auf dem Host, weitere Linux-Hosts per SSH und, wo Docker läuft, Test-Container aus Vorlagen.

*English in short: a self-hosted web app that creates, supervises and opens Claude Code sessions (running in tmux) from any browser, desktop or phone, on your own Linux machine. The interface is available in English and German, and all documentation exists in both languages: see [README.en.md](README.en.md).*

> **Kein Produkt von Anthropic.** SessionHarbor ist ein unabhängiges Projekt und steht in keiner Verbindung zu Anthropic. „Claude“ und „Claude Code“ sind Marken von Anthropic. Du brauchst eine eigene, gültige Claude-Code-Nutzung.

> **Sicherheit zuerst.** Die App gibt über den Browser Zugriff auf eine Shell und auf Claude Code auf deinen Rechnern. Betreibe sie nur hinter HTTPS, schalte nach der Einrichtung auf „nur Passkey“ um und lies [SECURITY.md](SECURITY.md).

## Schnellstart

Auf einem Linux-Rechner (getestet: Raspberry Pi OS / Debian 12; Ubuntu und andere Debian-Ableger sollten gehen), als normaler Benutzer, nicht als root:

```bash
curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh | bash
```

Das Skript prüft den Rechner, installiert Fehlendes (nach Rückfrage), baut die App, startet sie als Dienst und zeigt am Ende die **Adresse** und einen **Einrichtungscode** an. Im Browser gibst du den Code ein, legst deinen Zugang an und im Profil einen Passkey – fertig.

Du möchtest das Skript vorher ansehen? Dann so:

```bash
curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh -o setup.sh
more setup.sh            # Leertaste blättert, q beendet (statt more geht auch less, falls installiert)
bash setup.sh            # mit --dry-run zeigt es nur, was es täte; mit --yes fragt es nichts
```

Optionen: `--yes` (alle Rückfragen mit Ja, außer der Installation von Claude Code), `--install-claude` (Claude Code ohne Rückfrage installieren), `--lan` (App auch von anderen Geräten im Netzwerk erreichbar machen, sonst nur auf diesem Rechner), `--http` (zusammen mit `--lan`: Betrieb ohne HTTPS im Heimnetz, siehe unten), `--port N`, `--dry-run`.

**HTTPS oder nur HTTP im Heimnetz:** Die Anmeldung verlangt standardmäßig HTTPS, weil Browser das Sitzungs-Cookie über einfaches `http://` nur auf dem eigenen Rechner (`localhost`) speichern. Möchtest du die App von anderen Geräten nutzen, fragt das Skript, welchen Weg du willst: **HTTPS** über einen Reverse Proxy (Vorgabe, siehe [Reverse Proxy](#reverse-proxy-nginx-proxy-manager)) oder **nur HTTP im Heimnetz** ohne Proxy. Die zweite Wahl schreibt `INSECURE_HTTP=1` in die Konfiguration. Dann laufen Passwort und Sitzung unverschlüsselt durch dein Netz und Passkeys gehen nicht (Browser erlauben sie nur über HTTPS). Wähle das nur in einem vertrauten Heimnetz und mache die App nie aus dem Internet erreichbar. Mit `--yes` bleibt es bei HTTPS, es sei denn, du gibst `--http` an.

**Läuft etwas nicht?** `npm run doctor` im Ordner `~/session-harbor` prüft alles und sagt bei jedem Problem, was zu tun ist. Zur Not die [manuelle Installation](#manuelle-installation) weiter unten.

**Claude Code:** Fehlt es, bietet das Skript an, das offizielle Installationsskript von Anthropic auszuführen (`curl -fsSL https://claude.ai/install.sh | bash`, du bekommst die Adresse vorher angezeigt). Anmelden musst du dich danach selbst auf dem Rechner mit `claude auth login`, das geht nur dort. Ohne Claude Code läuft SessionHarbor, startet aber keine Claude Code Sessions.

## Installation mit Docker

Der zweite Weg, zum Ausprobieren oder wenn du ohnehin Docker betreibst (`amd64` und `arm64`). Die Datei [compose.yaml](compose.yaml) herunterladen, dann im selben Ordner:

```bash
docker compose up -d
docker compose exec sessionharbor cat /data/setup-code   # Einrichtungscode
```

Danach `http://localhost:3100` öffnen. Das Image wird mit jedem Release gebaut.

- **Kein Claude Code, keine lokalen Sessions:** Der Container ist nur die Schaltzentrale. Trage deine Rechner unter „Hosts“ per SSH ein, auch den, auf dem Docker läuft. Fehlen dort `tmux` oder Claude Code, zeigt die App das an, und du installierst sie über die Shell.
- **Von anderen Geräten** braucht die Anmeldung HTTPS (Reverse Proxy, dann `TRUSTED_PROXIES` auf dessen Adresse setzen). Zum Testen im Heimnetz geht `INSECURE_HTTP=1`, dann ohne Passkeys und unverschlüsselt. Beides steht auskommentiert in der `compose.yaml`.
- **Daten** (Datenbank, SSH-Schlüssel) liegen im Volume `sessionharbor-data`. `docker compose down -v` löscht sie.
- **Update:** `docker compose pull && docker compose up -d`
- **Passwort zurücksetzen:** `docker compose exec sessionharbor node server/dist/tools/create-admin.js NAME`; Anmeldeart: `… node server/dist/tools/login-mode.js status`
- **Selbst bauen:** `docker build -t sessionharbor .` im geklonten Repository.

## So sieht es aus

Alle Bilder zeigen eine Demo mit erfundenen Daten (Hosts, Sessions und Adressen sind ausgedacht). Die Oberfläche im Glas-Look gibt es auf Deutsch und Englisch; die englischen Bilder liegen in [docs/images/en/](docs/images/en/).

### Dashboard und Navigation

![Dashboard mit Hostzeilen (Zähler für Claude Code und Docker, Hardware-Angaben) und ausgeklappter Seitenleiste: links Dashboard, die Kategorien Hosts und Claude Code, unten Einstellungen und Profil](docs/images/dashboard.png)

Links die **Seitenleiste**, auf dem Desktop immer sichtbar. Jeder Bereich hat ein eigenes Symbol:

- **Dashboard** ist die Startseite mit allen Hosts. Jede Hostzeile zeigt als Zähler, wie viele Claude Code Sessions laufen und (bei Docker) wie viele Container, darunter Modell, Betriebssystem, Kerne und Arbeitsspeicher des Hosts. Dort legst du auch einen neuen Host an.
- **Hosts** (Server-Symbol): alle Rechner, die SessionHarbor verwaltet (der Rechner, auf dem die App läuft, und weitere per SSH). Der Pfeil klappt die Kategorie auf und zu, ein Klick auf einen Eintrag öffnet die Host-Seite.
- **Claude Code** (Terminal-Symbol): alle Sessions auf einen Blick, mit Status als Punkt und als Text (läuft oder beendet). Ein Klick öffnet das Terminal der Session.
- Das **+** neben „Hosts“ legt einen neuen Host an.
- **Einstellungen** und **Profil** (Passwort, Passkeys, Anmeldename) stehen fest unten.

### Seitenleiste einklappen

![Eingeklappte Seitenleiste: nur Symbole, beim Überfahren erscheint der Name der Kategorie über dem Inhalt](docs/images/seitenleiste-eingeklappt.png)

Wenn du Platz brauchst, klappst du die Leiste mit dem runden Griff am Rand oder mit `Strg` + `B` zu einer schmalen Symbolleiste zusammen. Dann bleibt **ein Symbol je Bereich** (Dashboard, Hosts, Claude Code, Einstellungen, Profil), keine Namen von Hosts oder Sessions. Beim Überfahren erscheint der Name als Hinweis, immer über dem Inhalt. Ein Klick auf **Hosts** oder **Claude Code** klappt die Leiste wieder auf und öffnet die Kategorie. Bei schmalen Fenstern (unter 1100 px) klappt sie von selbst zu, deine Wahl bleibt im Browser gespeichert.

### Host-Seite

![Host-Seite mit den Reitern Claude Code Sessions, Shell, Details und Sicherung, der Sessionliste und dem Formular für eine neue Session](docs/images/host-sessions.png)

Jeder Host hat vier Reiter: **Claude Code Sessions** (Liste mit Status, Öffnen, Starten, Dateien und „⋯“, daneben das Formular für eine neue Session), **Shell** (ein Terminal auf dem Host für Updates und Installationen), **Details** (was auf dem Host installiert ist) und **Sicherung** (Export und Import der Sessions). Fehlt auf einem Fremdhost tmux oder Claude Code, ist der Reiter Sessions gesperrt, und die Shell hilft beim Nachinstallieren. Alle Schaltflächen haben ein Symbol und reagieren beim Überfahren mit leichtem Anheben und Leuchten.

### Das Terminal einer Session

![Terminal einer laufenden Claude Code Session im Browser mit den Schaltflächen Palette, Dateien, Trennen, Neustart und Stopp](docs/images/terminal.png)

Ein Klick auf **Öffnen** zeigt die laufende Session in einem Terminal im Browser. Oben rechts liegen **Palette** (gespeicherte Skills, Prompts und Befehle mit einem Tipp einfügen, siehe [unten](#die-palette-lieblings-skills-und-bewährte-prompts-immer-zur-hand)), **Dateien**, **Trennen** (schließt nur die Verbindung, die Session läuft in tmux weiter), **Neustart** und **Stopp**. Du schließt die Seite, die Session läuft weiter.

### Die Palette: Lieblings-Skills und bewährte Prompts immer zur Hand

<p>
  <img src="docs/images/palette.png" alt="Palette im Terminal einer Session: gespeicherte Texte zum Antippen, etwa Skill installieren, Tests laufen lassen, Code-Review" width="49%">
  <img src="docs/images/einstellungen-palette.png" alt="Palette in den Einstellungen: Beschriftung, Text, Enter-Haken, Sortieren und Entfernen" width="49%">
</p>

Die Palette ist dein **zentraler Textspeicher für Claude Code**. Du legst einmal an, was du immer wieder brauchst, und holst es in jeder Session mit **einem Tipp** zurück: in neuen Projekten genauso wie in alten, auf jedem Host, am Desktop und am Handy. Ohne Suchen, ohne Abtippen, ohne Zettelkasten.

- **Lieblings-Skills und Plugins installieren:** Den Installationsbefehl (zum Beispiel `/plugin install …`) einmal speichern und in einer frischen Session sofort einspielen, statt ihn jedes Mal herauszusuchen.
- **Bewährte Prompts:** Code-Review vor dem Commit, „Tests laufen lassen und Fehler beheben“, „mach an der letzten Aufgabe weiter“, deine Vorgaben für Commit-Texte oder Refactorings. Was gut funktioniert hat, steht beim nächsten Projekt wieder bereit.
- **Befehlszeilen:** `git status -sb`, Build- und Testbefehle oder jede Zeile, die du sonst ständig tippst.

**Zentral:** Die Palette gehört zu deinem Benutzer, nicht zu einer Session. Eine neue Claude Code Session braucht dafür keine Einrichtung, die Einträge sind sofort da, in allen Sessions auf allen Hosts.

**So geht es:**

1. **Anlegen:** Einstellungen → Palette → „Eintrag hinzufügen“: Beschriftung (steht auf der Schaltfläche) und Text (darf mehrere Zeilen haben). Mit „Nach dem Einfügen Enter drücken“ wird der Text gleich abgeschickt, ohne den Haken wird er nur eingefügt, und du kannst ihn vor dem Absenden anpassen. Mit den Pfeilen sortierst du, „Speichern“ übernimmt die Liste.
2. **Benutzen:** Im Terminal einer Session oben auf „Palette“ tippen, den Eintrag antippen, fertig: Der Text erscheint in der Session.

**Grenzen:** höchstens 100 Einträge, Beschriftung bis 60 und Text bis 2000 Zeichen, keine Steuerzeichen (außer Zeilenumbruch und Tabulator), weil sie beim Einfügen wie Tastendrücke wirken würden. Die Texte liegen **unverschlüsselt** in der Datenbank: Keine Schlüssel oder Passwörter speichern. Die Palette ist nicht Teil der Sicherung der Sessions; sie liegt in der Datenbank `data/tmux-manager.db`.

### Dateien einer Session

![Datei-Explorer im Projektordner einer Session: Ordner, Dateien, Download, Hochladen, Neuer Ordner](docs/images/dateien.png)

Der Button **Dateien** öffnet einen Datei-Explorer für den Projektordner der Session, auch bei Sessions auf Fremdhosts: durchblättern, hoch- und herunterladen (auch per Ziehen auf das Fenster), Ordner anlegen, umbenennen, verschieben, löschen und Auswahlen als ZIP laden. Nichts wird stillschweigend überschrieben.

### Details eines Hosts

![Details-Reiter mit Prüfung von tmux, Claude Code und Login sowie den Einstellungen des Hosts](docs/images/host-details.png)

Die Prüfung zeigt, ob tmux und Claude Code installiert sind, ob ein Claude-Login gespeichert ist und unter welchem Benutzer alles läuft. Darunter die Einstellungen des Hosts (Name, Verbindung, Projektordner, Claude-Pfad).

### Docker-Container zum Testen

![Docker-Reiter eines Hosts: Vorlage zum Deployen und die Container-Liste mit Status, Ports und den Knöpfen Stoppen, Neu starten, Als Host hinzufügen und Entfernen](docs/images/docker-container.png)

Hat ein Host nutzbares Docker, erscheint der Reiter **Docker**: Vorlage wählen, deployen, Container ansehen, stoppen, neu starten, entfernen oder direkt als Host eintragen. Details im Abschnitt [Docker-Container zum Testen](#docker-container-zum-testen).

### Am Handy

<p>
  <img src="docs/images/handy-dashboard.png" alt="Dashboard am Handy mit Tab-Leiste unten" width="220">
  &nbsp;
  <img src="docs/images/handy-sessions.png" alt="Claude Code Sessions eines Hosts am Handy, der Tab Claude Code ist aktiv" width="220">
  &nbsp;
  <img src="docs/images/handy-terminal.png" alt="Terminal am Handy mit Tastenleiste für Strg, Esc, Tab, Pfeile und Enter" width="220">
</p>

Am Handy ersetzt eine **Tab-Leiste** unten die Seitenleiste (Dashboard, Claude Code, Einstellungen, Profil). Der Tab „Claude Code“ leuchtet auch auf den Session-Reitern eines Hosts. Im Terminal gehört der ganze Bildschirm der Session, die Kopfzeile zeigt nur Symbole, und eine **Tastenleiste** liefert, was die Handytastatur nicht hat: `Strg`, `Esc`, `Tab`, Pfeile und Enter, dazu **Einfügen** und **Text kopieren**. Die App lässt sich über HTTPS als App installieren (Symbol auf dem Startbildschirm, eigenes Fenster).

## Wofür das gut ist

- Du arbeitest viel mit Claude Code und willst an laufenden Sessions von überall weiterarbeiten, ohne dass dein Laptop an sein muss.
- Sessions starten nach einem Neustart des Rechners von selbst wieder (Autostart, `--continue`).
- Mehrere Rechner an einer Stelle: Der Rechner, auf dem die App läuft, und weitere Linux-Hosts per SSH.
- Eine Shell auf dem Host für Updates und Installationen, ohne zusätzliche Fernwartungssoftware.
- Deine Lieblings-Skills, bewährten Prompts und Befehlszeilen liegen zentral in der **Palette** und sind in jedem neuen Projekt mit einem Tipp zur Hand.

## Und was ist mit Remote Control, Claude Desktop und anderen Werkzeugen?

Claude Code bringt selbst vieles mit, und es gibt gute Werkzeuge drumherum. SessionHarbor **ersetzt davon nichts, sondern ergänzt es**: Die App startet deine Sessions mit `claude --remote-control`.

Was SessionHarbor dazu beiträgt, in einem Satz: **Claude Code Sessions auf deinen eigenen Rechnern, die nach einem Neustart von selbst wieder da sind, mit Terminal und Shell im Browser, geschützt durch Passkey, installiert mit einem Skript.**

**Mit und ohne Remote Control.** SessionHarbor ist selbst eine Fernbedienung für Claude Code: eine Webseite, die du im Heimnetz oder (hinter HTTPS) auch über das Internet aufrufst, am Handy, Tablet oder an jedem Rechner mit Browser. Dort siehst du alle Sessions und arbeitest direkt im Terminal weiter.

Das ist vor allem dann ein Vorteil, wenn du **kein Remote Control** hast. Remote Control und die Claude-App für unterwegs setzen eine Anmeldung bei Claude Code über ein claude.ai-Abo voraus. Mit einem API-Schlüssel, über Amazon Bedrock oder hinter einem Proxy gibt es sie nicht. SessionHarbor braucht dafür nichts davon: Die Sessions laufen auf deinem Rechner in tmux, und du bedienst sie über die eigene Seite, ohne Claude Desktop und ohne claude.ai/code. Hast du Remote Control, bleibt es zusätzlich nutzbar, weil die App jede Session mit `claude --remote-control` startet.

| Werkzeug | Das kann es gut | Wo SessionHarbor etwas anderes macht |
| --- | --- | --- |
| **Remote Control** (Anthropic, `claude remote-control`) | Eine laufende Session vom Handy oder Browser aus bedienen (Claude-App, claude.ai/code), Push-Hinweise, Server-Modus mit mehreren Sessions | Funktioniert nur mit claude.ai-Abo. SessionHarbor funktioniert auch mit API-Schlüssel, Bedrock oder Proxy, weil du die Session über deine eigene Seite bedienst. Remote Control läuft als normaler Prozess auf dem Rechner. Wird das Terminal geschlossen oder der Rechner neu gestartet, ist die Session offline, bis du sie selbst zurückholst; Anthropic empfiehlt auf entfernten Rechnern tmux oder screen. SessionHarbor übernimmt genau das: tmux, Autostart beim Start der App, Fortsetzen mit `--continue`. Dazu ein Terminal und eine Shell im Browser |
| **Claude Desktop, Reiter Code** (Anthropic, auch per SSH auf andere Rechner) | Komfortable Oberfläche, mehrere Sessions parallel, lokal, in der Cloud oder per SSH | Du brauchst das Programm auf dem Rechner, an dem du sitzt. Auf dem entfernten Rechner installiert es Claude Code und ein Hilfsprogramm. SessionHarbor läuft im Browser, auf jedem Gerät, ohne Programm auf dem Client |
| **Claude Code im Web** (Anthropic, Cloud-Sessions) | Aufgaben ohne eigene Hardware, Repo bei GitHub | Läuft in der Cloud von Anthropic. SessionHarbor ist für Sessions gedacht, die auf deinen Rechnern laufen sollen: eigene Dateien, eigene Werkzeuge, eigene MCP-Server |
| **Happy** (Open Source, Handy-App und Desktop) | Claude Code vom Handy aus bedienen, Ende-zu-Ende-Verschlüsselung, Sprache, Push-Hinweise | Eigene App für iOS und Android im Zentrum. SessionHarbor ist eine selbst gehostete Webseite ohne weitere App, mit Verwaltung mehrerer Rechner und einer Host-Shell |
| **CloudCLI / Claude Code UI** (Open Source, selbst hostbar) | Chat-Oberfläche, Dateien und Git im Browser, mehrere Agenten (Claude Code, Cursor CLI, Codex) | Eine Entwicklungsumgebung im Browser. SessionHarbor ist bewusst kleiner: es verwaltet die Sessions und ihre Terminals auf mehreren Rechnern und kümmert sich darum, dass sie laufen |
| **tmux + SSH von Hand** (zum Beispiel mit Termius am Handy) | Maximale Freiheit, nichts zu installieren | Das ist die Grundlage, auf der SessionHarbor aufbaut. Die App nimmt dir das Anlegen, Fortsetzen, Starten nach dem Neustart und den Überblick über mehrere Rechner ab, und du brauchst am Handy keinen SSH-Schlüssel |

Es gibt weitere kleine Projekte, die tmux mit einer Weboberfläche für Claude Code verbinden (etwa ClawIDE). Die Idee ist also nicht neu, und das ist gut so: Es zeigt, dass der Bedarf echt ist. SessionHarbor setzt den Schwerpunkt auf **Betrieb und Sicherheit** (Autostart, Passkey, Host-Schlüssel per Fingerabdruck bestätigt, ein Installationsskript mit Prüfung, `npm run doctor` sagt dir bei Problemen, was zu tun ist).

### Häufige Einwände

**„Das kann Claude doch schon.“** Zum Teil, und genau darauf baut SessionHarbor auf. Remote Control bedient eine laufende Session aus der Ferne. Es sorgt nicht dafür, dass die Session nach einem Neustart wieder da ist, und es gibt dir keine Shell auf dem Rechner. Beides leistet SessionHarbor, und Remote Control bleibt dabei nutzbar.

**„Dann nehme ich Claude Desktop mit SSH.“** Das ist eine gute Wahl, wenn du ohnehin am Desktop arbeitest. SessionHarbor ist für den Fall gedacht, dass du nur einen Browser hast (Handy, Tablet, fremder Rechner) oder keine Desktop-App installieren willst.

**„Ich nutze schon Happy oder CloudCLI.“** Dann musst du nicht wechseln. SessionHarbor passt, wenn du eine kleine, selbst gehostete Seite willst, die nur Sessions und Hosts verwaltet, und Wert auf Passkey-Anmeldung und ein Setup legst, das auch ohne Docker auskommt.

**„tmux und SSH reichen mir.“** Dann brauchst du SessionHarbor vermutlich nicht. Es lohnt sich, sobald du mehrere Sessions oder Rechner hast, vom Handy aus arbeitest oder willst, dass nach einem Neustart alles wieder läuft, ohne dass du dich einloggst.

**„Ich habe kein Abo, nur einen API-Schlüssel.“** Dann gibt es für dich kein Remote Control, und die Claude-App für unterwegs bleibt dir verschlossen. Mit SessionHarbor arbeitest du trotzdem von überall an deinen laufenden Sessions: im Browser-Terminal, auf deinem eigenen Rechner, ohne weiteres Konto.

**„Eine Shell im Browser ist ein Risiko.“** Ja, deshalb steht die Sicherheit vorn: Passkey-Pflicht möglich, erneute Bestätigung vor der Host-Shell, eigener SSH-Schlüssel und bestätigte Fingerabdrücke, HTTPS als Vorgabe. Was die App kann und wovor sie nicht schützt, steht offen in [SECURITY.md](SECURITY.md).

**„Source-available statt Open Source?“** Die Lizenz ([PolyForm Shield](LICENSE)) erlaubt jede Nutzung, auch im Unternehmen, und das Ändern. Verboten ist nur, damit ein konkurrierendes Produkt oder einen Dienst anzubieten. Der Quelltext ist offen, die Lizenz keine OSI-Lizenz (siehe unten).

### Wann du SessionHarbor nicht brauchst

- Du willst nur gelegentlich vom Handy aus eine Session auf deinem Arbeitsrechner steuern: Remote Control reicht.
- Du arbeitest immer am Desktop und hast Claude Desktop: Der Reiter Code mit SSH deckt das ab.
- Du willst eine Entwicklungsumgebung mit Dateibaum, Git und Editor im Browser: CloudCLI ist näher daran.
- Du hast keinen eigenen Rechner (Pi, Heimserver, VPS): Cloud-Sessions von Anthropic sind einfacher.

*Stand der Angaben zu anderen Werkzeugen: Dezember 2026, nach deren eigener Dokumentation ([Remote Control](https://code.claude.com/docs/en/remote-control), [SSH in Claude Desktop](https://code.claude.com/docs/en/desktop-ssh), [Happy](https://happy.engineering/docs/), [CloudCLI](https://github.com/siteboon/claudecodeui)). Die Werkzeuge entwickeln sich schnell. Stimmt etwas nicht mehr, sag es bitte in einem Issue.*

## Sicherheitsprüfungen

Die App wurde mehrfach auf Sicherheit geprüft: mit einem Security-Audit-Skill (drei Läufe), mit einem externen Test von außen (Strix) und mit einem Claude Code Security Review. Dabei wurde keine Schwachstelle gefunden, die sich ausnutzen ließ. Kleinere Hinweise wurden behoben. Das sind automatisierte Prüfungen, kein Test durch Fachleute, und sie finden nicht alles. Wer eine Lücke findet, meldet sie bitte privat (siehe [SECURITY.md](SECURITY.md)).

## Lizenz

[PolyForm Shield 1.0.0](LICENSE). Du darfst die Software für jeden Zweck nutzen, ändern und weitergeben (privat, im Unternehmen, intern), **außer** um damit ein Produkt oder einen Dienst anzubieten, der mit SessionHarbor konkurriert. Das ist **keine** Open-Source-Lizenz im Sinne der OSI, sondern eine „source-available“-Lizenz; der Quelltext ist offen, das Verkaufen als eigenes Produkt nicht. Maßgeblich ist der Lizenztext in [LICENSE](LICENSE). Das ist keine Rechtsberatung. Drittanbieter-Lizenzen: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Beiträge: [CONTRIBUTING.md](CONTRIBUTING.md).

**Ausgesperrt (neues Handy, Passkeys weg, Passwort vergessen)?** Das steht im Abschnitt [Anmeldung: Passwort und Passkey ein- und ausschalten, Notfall](#anmeldung-passwort-und-passkey-ein--und-ausschalten-notfall). Kurzfassung: auf dem Server `npm run login-mode -w server -- password`.

Aufbau und Entscheidungen stehen in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).

## Stand

Erprobt auf Raspberry Pi OS (Debian 12, aarch64) mit Node 22, tmux 3.x und Claude Code. Andere Linux-Systeme mit systemd sollten funktionieren, sind aber nicht getestet. Die Installationsanleitung unten ist noch nicht auf vielen frischen Systemen durchgespielt, Rückmeldungen sind willkommen.

Fertig: Anmeldung (Passwort und Passkey, abschaltbar auf nur Passkey, Anmeldename änderbar), Claude Code Sessions anlegen, starten, stoppen, neustarten und löschen, Autostart, Web-Terminal mit Tastenleiste fürs Handy, Datei-Explorer je Session (auch auf Fremdhosts, mit ZIP-Download), Palette gespeicherter Texte und Zwischenablage im Terminal, installierbar als App (PWA), Oberfläche auf Englisch und Deutsch, Host-Shell, weitere Hosts per SSH (mit Claude Code Sessions und Shell), Einstellungen je Host, Sicherung je Host (Export/Import), responsive Oberfläche.

## Bedienung

**Begriffe:** Was die App startet, heißt **Claude Code Session**. „Shell“ ist das normale Terminal auf einem Host. tmux erscheint nur in den Host-Details und als Hinweis „tmux fehlt“.

**Sprache:** README und Doku gibt es auf Deutsch und Englisch (`README.md`, `README.en.md` und so weiter). Die Oberfläche gibt es auf Englisch (Voreinstellung) und Deutsch. Solange nichts von Hand gewählt ist („Automatisch“), folgt die App bei jedem Besuch der Browsersprache und speichert nichts. Umschalten lässt sich auf der Anmeldeseite und im Profil, nur eine Auswahl von Hand wird im Browser gespeichert (`localStorage`).

**Desktop (ab 900 px Breite):** links die feste Seitenleiste, rechts der Inhalt. Die Seitenleiste hat immer dieselben Bereiche:

- **Dashboard** (auch Klick auf Icon und Titel): die Hostliste mit „+ Host hinzufügen“.
- **Hosts:** alle Hosts zum Anspringen (der Raspberry Pi, auf dem die App läuft, und weitere).
- **Claude Code:** alle Sessions mit Status, nach Host gruppiert, mit Direktsprung ins Terminal.
- **Einstellungen:** die **Palette** (deine Lieblings-Skills, Prompts und Befehle, die du im Terminal mit einem Tipp einfügst, siehe oben), „Als App installieren“ und „Über SessionHarbor“ (Version, Commit, Build-Datum).
- Ganz unten das **Profil** mit dem Anmeldenamen (Passwort, Passkeys, Anmeldename, Abmelden).

**Host-Seite:** Oben Name und Status des Hosts, darunter die Reiter. Es gibt **Shell**, **Details** und **Sicherung**. **Claude Code Sessions** steht vorn und erscheint nur dort, wo es nutzbar ist: auf dem Raspberry Pi immer, auf Fremdhosts erst, wenn tmux und Claude Code dort installiert sind.

- **Claude Code Sessions:** Liste mit Suche und Status (läuft, beendet). Pro Session führt „Öffnen“ (laufend) oder „Starten“ (beendet) weiter, hinter „⋯“ liegen Umbenennen, Neustarten, Stoppen und Löschen. „Umbenennen“ ändert nur den Anzeigenamen in der App (Navigation, Liste, Terminal-Kopf); der tmux-Name und der Remote-Name in Claude Code bleiben, und leer gelassen gilt wieder der tmux-Name. Am Desktop steht das Formular „Neue Claude Code Session“ daneben, am Handy hinter „+ Neu“. Im Terminal einer Session stehen oben „Palette“, „Dateien“, „Trennen“, „Neustart“ und „Stopp“. „Trennen“ (auch am Handy) schließt nur die Verbindung, die Session läuft in tmux weiter, und „Neu verbinden“ holt sie zurück. In der Shell eines Hosts beendet „Trennen“ die Shell, denn dort liegt kein tmux dazwischen; die Verbindung wird danach nicht von selbst neu aufgebaut.
- **Shell:** normales Terminal auf dem Host, siehe unten.
- **Details:** bei jedem Host gleich aufgebaut: „Details“ (Prüfung: tmux, Claude Code, Claude-Login, Benutzer, Projektordner, „Neu prüfen“), „Einstellungen“ (Name, Verbindung, Projektordner, Claude-Pfad, „Bearbeiten“) und bei Fremdhosts „Host entfernen“.
- **Sicherung:** Export und Import der Sessions dieses Hosts.

**Dateien einer Session:** In der Zeile jeder Claude Code Session öffnet der Button „Dateien“ einen Datei-Explorer für den Projektordner (nie darüber hinaus). Du kannst Ordner durchblättern, Dateien herunterladen und hochladen (mehrere auf einmal, auch per Ziehen auf das Fenster; Ordner lassen sich nicht hochladen), neue Ordner anlegen, umbenennen, verschieben und löschen. Mehrfachauswahl ist möglich. Ordner und Auswahlen lädt die App als ZIP herunter (unkomprimiert, höchstens 5000 Dateien und 2 GiB). Eine vorhandene Datei wird nie stillschweigend überschrieben: Die App fragt nach (überschreiben, mit neuem Namen hochladen, überspringen). Eine hochgeladene Datei darf höchstens `MAX_UPLOAD_BYTES` groß sein (Standard 200 MB), es laufen höchstens 6 Übertragungen gleichzeitig, und eine Übertragung ohne Fortschritt bricht nach 60 Sekunden ab. Das gilt auch für Sessions auf Fremdhosts (solange der Host erreichbar ist). Fremdhosts brauchen dafür Linux mit GNU-Werkzeugen (`realpath`, `find`, `stat`, `tar`, `head`, `ln`, `mv`) und `/proc`; ein ZIP-Download bricht dort mit einem Fehler ab, wenn sich eine Datei während des Packens ändert (dann einfach erneut herunterladen).

**Handy (unter 900 px):** getrennte Bildschirme mit Tab-Leiste unten: **Dashboard**, **Claude Code** (zuletzt geöffnete Session), **Einstellungen** und **Profil**. Im geöffneten Terminal gehört der ganze Bildschirm dem Terminal: oben Zurück-Pfeil, Session-Auswahl und Status, unten die Tastenleiste mit Strg (gilt für das nächste Zeichen), Esc, Tab, Pfeilen, Enter, Einfügen und Text kopieren (zeigt den Bildschirmtext zum Markieren). In der Kopfzeile zeigen die Schaltflächen nur Symbole, der Name bleibt als Beschriftung für Screenreader. Ein senkrechter Wisch blättert im Verlauf, sobald tmux die Maus anfordert (`mouse on`).

Jeder Bildschirm hat eine eigene Adresse nach dem `#` (`#/hosts`, `#/hosts/ID/sessions|shell|details|sicherung`, `#/terminal/ID`, `#/profil`, `#/einstellungen`; der Raspberry Pi hat die ID `pi`). Die Zurück-Taste von Android und das Neuladen bleiben dadurch im selben Bildschirm.

## Manuelle Installation

Das Setup-Skript (siehe Schnellstart) erledigt alles hier Beschriebene. Wer lieber selbst Hand anlegt oder eine andere Distribution nutzt, findet hier die einzelnen Schritte.

### Voraussetzungen

- Linux mit systemd. Benutzerdienste müssen auch ohne Anmeldung laufen: `sudo loginctl enable-linger $USER` (einmalig).
- Node.js ab Version 22.12 (die gewünschte Version steht in `.nvmrc`, am einfachsten mit nvm), `git` und `tmux`.
- `build-essential` und `python3`, weil `node-pty` beim `npm ci` gebaut wird.
- Claude Code installiert und angemeldet (`claude auth login`), Standardpfad `~/.local/bin/claude`.

### Erstinstallation

```bash
git clone https://github.com/froemer4773/session-harbor ~/session-harbor
cd ~/session-harbor
nvm install                          # Node-Version aus .nvmrc (22), danach: nvm use
./scripts/install.sh                 # legt den systemd-Benutzerdienst an und aktiviert ihn
```

Vor dem ersten Start die Konfiguration anlegen (siehe unten). Läuft ein Reverse Proxy auf einem anderen Gerät, braucht die Datei mindestens `HOST=` mit der LAN-Adresse des Pi:

```bash
echo "HOST=192.168.1.50" >> ~/.config/session-harbor.env   # eigene Adresse des Pi eintragen
./scripts/deploy.sh                                   # pull, npm ci, Build, Dienst starten, Health-Check
```

Danach den Einrichtungscode abrufen (`cat data/setup-code`), die App im Browser öffnen und den Zugang anlegen. Alternativ im Terminal: `npm run create-admin -w server -- NAME` (Passwort wird verdeckt abgefragt, mindestens 12 Zeichen).

`create-admin` braucht ein interaktives Terminal. Mit demselben Befehl setzt du später das Passwort zurück, dabei werden alle Login-Sitzungen beendet. Zu Passwort und Passkey siehe den Abschnitt „Anmeldung“ unten (nach der Einrichtung der Passkeys lässt sich die Passwort-Anmeldung abschalten).

Danach ist die App unter `http://HOST:PORT` erreichbar. Zugriff von außen und HTTPS übernimmt ein Reverse Proxy (siehe unten). Der Dienst lässt sich mit `systemctl --user status|restart|stop session-harbor` bedienen.

## Aktualisieren

Zum Aktualisieren rufst du im Ordner der App `./scripts/deploy.sh` auf. Das Skript holt den Stand, nutzt dieselbe Node-Version wie der Dienst (`.nvmrc`, mindestens 22), aktualisiert die Dienstdatei, installiert mit `npm ci`, baut neu, startet den Dienst neu und prüft `/api/health`. Am Ende steht „OK: App läuft.“. Laufende tmux-Sessions bleiben beim Neustart bestehen.

**Als App installieren:** Über HTTPS bietet Chrome „App installieren“ an (Desktop: Symbol in der Adressleiste oder Menü, Android: Menü oder Hinweis unten), und in den Einstellungen gibt es die Karte „Als App installieren“ mit einem Knopf. Danach öffnet sich SessionHarbor in einem eigenen Fenster bzw. vom Startbildschirm, ohne die Browserleiste. Auf dem iPhone geht es über Teilen → „Zum Home-Bildschirm“. Ohne HTTPS (`INSECURE_HTTP=1` im Heimnetz) bietet Chrome die Installation nicht an. Die App braucht weiter die Verbindung zum Server, offline läuft sie nicht.

Welche Version läuft, siehst du unten in der Seitenleiste und in den Einstellungen („Über SessionHarbor“); nach einem Update auf dem Server erscheint in offenen Tabs der Hinweis „Neu laden“. Was sich in welcher Version geändert hat, steht in [CHANGELOG.md](CHANGELOG.md).

Nach einem Update die Seite im Browser mit `Strg+F5` neu laden, am Handy den Tab schließen und neu öffnen, sonst kann noch die alte Version im Cache liegen.

## Konfiguration

Zwei technische Bezeichnungen heißen aus Altgründen weiterhin `tmux-manager`: die Datenbankdatei `data/tmux-manager.db` und das Sicherungsformat `tmux-manager-config` (Dateiname der Sicherung). Sie umzubenennen würde bestehende Daten und Sicherungsdateien unbrauchbar machen. Dienst und Konfigurationsdatei heißen `session-harbor`; `scripts/install.sh` stellt einen älteren Dienst `tmux-manager` und die Datei `~/.config/tmux-manager.env` beim nächsten Deploy selbst um.

Optionale Datei `~/.config/session-harbor.env` (eine Variable pro Zeile, nach Änderungen `systemctl --user restart session-harbor`):

| Variable | Bedeutung | Standard |
| --- | --- | --- |
| `HOST` | Adresse, auf der die App lauscht. Läuft der Proxy auf einem anderen Gerät, die LAN-Adresse des Pi eintragen | `127.0.0.1` |
| `PORT` | Port der App | `3100` |
| `ALLOWED_ORIGIN` | Fester Origin für Anfragen, z. B. `https://tmux.example.com`. Ohne Angabe wird der Origin gegen den Host-Header geprüft | nicht gesetzt |
| `INSECURE_HTTP` | `1` = Sitzungs-Cookie ohne `Secure`, damit die Anmeldung auch über `http://` von anderen Geräten klappt. Nur für den Heimnetzbetrieb ohne HTTPS (Passwort und Sitzung unverschlüsselt, keine Passkeys), nie aus dem Internet erreichbar machen. Nur der Wert `1` zählt | nicht gesetzt (HTTPS nötig) |
| `TRUSTED_PROXIES` | Adressen oder Netze (kommagetrennt), deren `X-Forwarded-For` die App für die Client-Adresse (Sperre, Log) glaubt. `none` = nie. Empfohlen: die Adresse des Reverse Proxys; ohne Angabe und mit `HOST` im Netz warnt der Start im Log | lokales Netz (`loopback, linklocal, uniquelocal`) |
| `CSP_MODE` | Content-Security-Policy der App: `enforce`, `report-only` (nur melden, nicht blockieren) oder `off`. Andere Werte gelten als `enforce`. Geht nach einem Update etwas nicht mehr, hilft `off` und ein Neustart | `enforce` |
| `DATA_DIR` | Ordner der SQLite-Datenbank | `data/` im Repo-Ordner |
| `PROJECTS_DIR` | Basisordner der Projekte dieses Pi (Vorgabe; in der App unter Details → Einstellungen änderbar, das gilt dann vor der Datei) | `~/tmux_projects` |
| `CLAUDE_BIN` | Pfad zu Claude Code auf diesem Pi (Vorgabe, ebenfalls in der App änderbar) | `~/.local/bin/claude` |
| `MAX_UPLOAD_BYTES` | Größte erlaubte hochgeladene Datei im Datei-Explorer in Bytes (ungültige Werte gelten als nicht gesetzt). Der Proxy muss mindestens so viel durchlassen, siehe unten | `209715200` (200 MB) |
| `CLAUDE_CONFIG_DIR` | Ordner mit der `.claude.json` von Claude Code | `~` |

## Reverse Proxy (Nginx Proxy Manager)

Proxy Host mit diesen Werten, jeweils in den getrennten Feldern (Scheme, Host und Port nicht als URL in ein Feld schreiben, sonst antwortet der Proxy mit einem 500):

- Scheme `http`, Forward Hostname/IP = Adresse des Pi (ohne `http://`), Forward Port `3100`.
- **Websockets Support** einschalten, das Terminal braucht es.
- SSL-Zertifikat für die Domain, „Force SSL“.

- **Uploads im Datei-Explorer:** Ein Proxy mit kleinem Standardlimit lehnt größere Uploads ab (reines nginx z. B. ab 1 MB; beim Nginx Proxy Manager kann der Standard höher liegen, bitte prüfen). Für Uploads bis 200 MB im Feld „Advanced“ (Custom Nginx Configuration) des Proxy-Eintrags `client_max_body_size 200m;` eintragen (bei geändertem `MAX_UPLOAD_BYTES` entsprechend anpassen). Für lange Übertragungen die Zeitgrenzen erhöhen, z. B. `proxy_read_timeout 300s;` und `proxy_send_timeout 300s;`. Für Downloads ist keine Einstellung zur Pufferung nötig: Die App schaltet sie selbst ab (`X-Accel-Buffering: no`). Der Proxy muss zur App HTTP/1.1 sprechen (nginx: `proxy_http_version 1.1;`, für WebSockets ohnehin nötig): Bei HTTP/1.0 sähe ein abgebrochenes ZIP wie ein sauberes Ende aus (es hätte trotzdem kein Verzeichnis am Ende).

- **Kopfzeilen:** Die App setzt `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` und eine CSP selbst (siehe `CSP_MODE`). Strict-Transport-Security (HSTS) setzt der Proxy, wenn du es willst. Kommt später ein CDN oder ein zweiter Proxy davor, die Prüfung auf Request-Smuggling am Proxy wiederholen (der Rand toleriert ein bloßes LF als Zeilenende). Vor jedem Release `npm audit --omit=dev` ausführen.

Der Pi sollte im Router eine feste Adresse bekommen, sonst zeigt der Proxy-Eintrag nach einem Wechsel ins Leere. Der Port der App ist im Heimnetz offen und nur durch die Anmeldung geschützt, aus dem Internet ist nur der Proxy erreichbar.

Passkeys sind an die Domain gebunden, unter der sie angelegt wurden. Nach einem Domainwechsel müssen sie neu angelegt werden (bei „nur Passkey“ vorher mit `login-mode password` das Passwort wieder zulassen, siehe „Anmeldung“). Über die IP-Adresse funktionieren Passkeys nicht.

## Anmeldung: Passwort und Passkey ein- und ausschalten, Notfall

**Das Wichtigste vorweg:** Alles, was die Anmeldung betrifft, stellt man **auf dem Pi per SSH** ein, nie in der App. Das ist Absicht: Wer die App erreicht, kann sich so nicht selbst die Hintertür öffnen. Der Befehl heißt `login-mode`, das Passwort setzt `create-admin` zurück.

### Die zwei Anmeldearten

| Art | Anmeldung | Passwort-Schnittstellen der App |
|---|---|---|
| `password` (Voreinstellung nach dem Einrichten) | Passwort **und** Passkey | an |
| `passkey` | nur Passkey | aus (Antwort 404: Anmeldung, „Passwort ändern“, Passwort-Bestätigung) |

Im Modus `passkey` gibt es von außen nichts mehr, was man mit Passwörtern durchprobieren könnte. Das Passwort bleibt aber in der Datenbank gespeichert, damit man jederzeit zurückschalten kann.

### Befehle (auf dem Pi, im Ordner der App)

```bash
cd ~/session-harbor                                 # Ordner der App; Node >= 22: source ~/.nvm/nvm.sh && nvm use 22
npm run login-mode -w server -- status            # zeigt die aktuelle Art und die Zahl der Passkeys
npm run login-mode -w server -- passkey           # nur noch Passkey (alle Sitzungen enden, neu anmelden)
npm run login-mode -w server -- password          # Passwort und Passkey wieder erlauben (Fallback)
npm run create-admin -w server -- NAME            # Passwort neu setzen (mind. 12 Zeichen), beendet alle Sitzungen
```

- Das Argument steht **direkt** nach `--`, genau eines: `status`, `passkey` oder `password`. Es wirkt **sofort**, ein Neustart des Dienstes ist nicht nötig.
- `passkey` wird verweigert, solange **kein** Passkey registriert ist (sonst sperrt man sich aus). Es beendet alle Sitzungen, auch die per Passwort angemeldeten.
- `password` ändert kein Passwort und löscht keine Passkeys, es lässt nur die Passwort-Anmeldung wieder zu.
- Den **Anmeldenamen** kannst du in der App unter Profil ändern. `create-admin NAME` und der Name beim Anmelden müssen dann der **aktuelle** Name sein: `login-mode status` zeigt ihn. Ein anderer Name wird von `create-admin` verweigert, sobald es schon einen Benutzer gibt.
- `create-admin NAME` setzt das **Passwort** neu (oder legt den Benutzer an) und braucht ein interaktives Terminal. Es ändert nichts an der Anmeldeart. Im Modus `passkey` hilft ein neues Passwort erst, nachdem man mit `login-mode password` die Passwort-Anmeldung wieder erlaubt hat.

### Notfälle: was tun, wenn …

| Lage | Lösung |
|---|---|
| **Neues Handy oder Rechner, ein alter Passkey geht noch** | Mit dem alten Gerät anmelden → Profil → „Passkey hinzufügen“ (die App fragt vorher per Passkey nach) → auf dem neuen Gerät anmelden. Den alten Passkey danach im Profil entfernen. Es bleibt immer mindestens ein Passkey. |
| **Alle Passkeys unbrauchbar** (Gerät verloren, getauscht, Domain gewechselt) | 1. Auf dem Pi: `npm run login-mode -w server -- password`. 2. In der App mit Benutzername und Passwort anmelden. 3. Im Profil die alten Passkeys entfernen und auf dem neuen Gerät einen neuen anlegen. 4. Auf dem Pi: `npm run login-mode -w server -- passkey`. |
| **Passkeys unbrauchbar und Passwort vergessen** | Auf dem Pi: `npm run login-mode -w server -- password`, dann `npm run create-admin -w server -- NAME` (neues Passwort), dann wie in der Zeile davor ab Schritt 2. |
| **Nur das Passwort vergessen** (Passkey geht) | Nichts nötig, mit Passkey anmelden. Ein neues Passwort setzt `create-admin`. |
| **Nicht sicher, wie es gerade steht** | `npm run login-mode -w server -- status` |
| **Kein SSH-Zugang zum Pi** | Es gibt von der App aus keinen Weg, das ist die Sicherheit. Erst wieder auf den Pi kommen (Tastatur und Bildschirm, anderer SSH-Schlüssel), dann die Zeilen oben. |

Wichtig bei einem **Domainwechsel** (z. B. neuer Proxy-Eintrag): Passkeys sind an die Domain gebunden, die alten gelten nicht mehr. Vor dem Wechsel auf `password` zurückschalten, danach neue Passkeys anlegen und wieder auf `passkey` stellen.

Empfehlung: immer **mindestens zwei Passkeys** auf zwei Geräten haben (z. B. Handy und Rechner), dann braucht man den Notfall fast nie.

### Ablauf der Anmeldung im Alltag

- **Passkey anlegen:** angemeldet im Profil → „Passkeys“ → „Passkey hinzufügen“ (Fingerabdruck, Gesicht oder Geräte-PIN). Höchstens 20, einzeln entfernbar. Im Modus `passkey` verlangt die App dazu eine erneute Passkey-Bestätigung, und der letzte Passkey lässt sich nicht entfernen.
- **Host-Shell:** Vor dem Öffnen wird die Person erneut bestätigt (Passwort im Modus `password`, Passkey im Modus `passkey`). Die Bestätigung gilt 5 Minuten.
- **Sperre:** Nach 5 Fehlversuchen von derselben Adresse gibt es 15 Minuten Pause. Eine Anmeldung gilt höchstens 14 Tage und endet nach 7 Tagen ohne Nutzung.
- **Technisch:** Die Anmeldeart steht in der Datenbank (`data/tmux-manager.db`, Tabelle `settings`, Schlüssel `login_mode`) und wird bei jeder Anfrage gelesen. Die Quelltexte sind `server/src/loginMode.ts` und `server/src/tools/login-mode.ts`, Einzelheiten in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).

## Claude Code Sessions

- Name und Ordner: Buchstaben, Ziffern, `_` und `-`, bis 40 Zeichen, nicht mit `-` beginnend. Der Ordner liegt im Projektordner des Hosts (beim Raspberry Pi standardmäßig `~/tmux_projects`) und wird bei Bedarf angelegt.
- Gestartet wird `claude --remote-control NAME` im Projektordner. `--continue` kommt ab dem zweiten Start dazu, wenn „Nach Reboot fortsetzen“ gewählt ist.
- **Vorhandenes Projekt übernehmen** (Häkchen im Formular): Der Ordner muss schon existieren, sonst passiert nichts (409). Die App legt ihn nie neu an und ändert seinen Inhalt nicht. Schon der erste Start nutzt `--continue`, Claude setzt also die letzte Unterhaltung in diesem Ordner fort. Wer ein Projekt mit Claude-Verlauf verschiebt, muss Ordner, Verlaufsordner (`~/.claude/projects/…`) und den Schlüssel in `~/.claude.json` gemeinsam umziehen.
- Legt die App auf dem Raspberry Pi einen Ordner selbst neu an, trägt sie ihn in `~/.claude.json` als vertraut ein, sonst fragt Claude Code beim ersten Start nach. Bestehende Ordner werden nie automatisch als vertraut markiert, auf Fremdhosts trägt die App gar nichts ein.
- Beim Start der App werden alle Sessions mit Autostart angelegt, die nicht laufen: erst auf dem Raspberry Pi, dann auf jedem Fremdhost. Ein nicht erreichbarer Host wird im Log gemeldet und übersprungen.
- Der Name ist je Host eindeutig. Heißt er wie eine bereits laufende tmux-Session, die nicht aus der App stammt, wird das abgelehnt (409). Fremde tmux-Sessions werden nie verwaltet, gestoppt oder gelöscht.
- „Löschen“ beendet die Session und entfernt den Eintrag. Der Projektordner bleibt erhalten.
- Das Schließen des Terminals im Browser beendet nur die Verbindung, die Session läuft weiter. Höchstens 8 Terminals gleichzeitig.

## Hosts

Die App kennt den **Raspberry Pi** (dort läuft sie) und beliebig viele weitere **Linux-Hosts per SSH**. Die App selbst ist von den Sessions losgelöst: Jeder Host hat dieselben Reiter und dieselben Einstellungen.

**Host hinzufügen** (Dashboard → „+ Host hinzufügen“):

1. Name, Adresse (IP oder DNS-Name), Port und SSH-Benutzer eintragen, „Fingerabdruck abrufen“.
2. Den angezeigten Fingerabdruck auf dem Host vergleichen: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Nur bei Übereinstimmung bestätigen. Die App merkt sich diesen Host-Schlüssel und bricht ab, falls er sich ändert.
3. Den **öffentlichen Schlüssel der App** (wird angezeigt, mit „Schlüssel kopieren“) auf dem Host in `~/.ssh/authorized_keys` des SSH-Benutzers eintragen (Ordner `.ssh` mit Rechten 700, Datei mit 600).
4. In den Details auf „Neu prüfen“: Erreichbarkeit, tmux, Claude Code, Benutzer. Der Schlüssel der App liegt in `data/ssh/id_ed25519` (ohne Passphrase, nur für die App, nicht im Repository und nicht in der Sicherung).

**Was ein Fremdhost kann:**

- **Shell:** immer, sobald er erreichbar ist, auch ohne tmux. Dort lässt sich tmux nachinstallieren.
- **Claude Code Sessions:** nur, wenn auf dem Host tmux **und** Claude Code installiert sind (Claude standardmäßig unter `~/.local/bin/claude`). Sonst sagt der Reiter „tmux fehlt“ bzw. „Claude Code fehlt“. Beim ersten Start in einem neuen Ordner fragt Claude im Terminal selbst nach dem Vertrauen, das einmal bestätigen.
- Läuft ein Host nicht, bremst er die Liste nicht: Seine Sessions stehen auf „unbekannt“, Aktionen darauf melden einen Fehler, der Eintrag bleibt.
- **Host entfernen** löscht nur den Eintrag und die Session-Einträge in der App. Auf dem Host laufende tmux-Sessions bleiben, und den App-Schlüssel in `authorized_keys` sollte man dort selbst löschen.

**Einstellungen eines Hosts** (Details → „Einstellungen“ → „Bearbeiten“):

- Änderbar sind Name, Projektordner und Claude-Pfad, bei Fremdhosts zusätzlich Adresse, Port und SSH-Benutzer. Pfade sind absolut oder beginnen mit `~/`.
- Ändern sich Adresse oder Port, ruft die App den Fingerabdruck neu ab, und er muss wie beim Anlegen verglichen und bestätigt werden.
- Der **Projektordner** lässt sich nur ändern, solange der Host keine Claude Code Sessions in der App hat: Ihre Ordner werden relativ dazu aufgelöst, ein neuer Ordner würde beim nächsten Start leer angelegt. Der **SSH-Benutzer** lässt sich mit Sessions nur ändern, wenn der Projektordner absolut ist (`~/` zeigt sonst auf ein anderes Home).
- Beim **Raspberry Pi** gelten die Einträge aus der App vor `PROJECTS_DIR` und `CLAUDE_BIN` der Konfigurationsdatei. Trägt man den bisherigen Wert wieder ein, gilt wieder die Datei. Eine Änderung wirkt sofort, ohne Neustart.

**Shell** : Reiter „Shell“ eines Hosts öffnet die Login-Shell, auf dem Raspberry Pi die des App-Benutzers, bei Fremdhosts `ssh -tt` mit dem Schlüssel der App. Das ist mächtig (Updates, Installationen), deshalb verlangt die App vorher eine erneute Bestätigung (Passwort oder Passkey, gilt 5 Minuten). Höchstens 4 Shells gleichzeitig. Im Log stehen nur Öffnen und Schließen mit Benutzer, Adresse und Dauer, nie Eingaben. Wer die App übernimmt, käme damit auf alle Hosts: Schlüssel der App, Bestätigung und Log mildern das, ersetzen aber keinen sicheren Betrieb (siehe [SECURITY.md](SECURITY.md)).

**Dateien in der Shell:** Der Knopf „Dateien“ im Kopf der Shell öffnet denselben Datei-Explorer für den ganzen Host: Er startet im Home-Ordner und reicht bis `/`, mit den Rechten des Benutzers (ohne `sudo`). Jeder Zugriff verlangt die Bestätigung der Shell; nach 5 Minuten fragt die App erneut.

## Host-Prüfung

Jeder Host hat unter Details die Karte „Details“ mit einer Prüfung: ob tmux und Claude Code gefunden wurden (Version, Pfad), ob bei Claude ein Login gespeichert ist (mit Ablaufdatum), der Linux-Benutzer, unter dem Claude und die Sessions laufen, und der Projektordner. Oben auf der Host-Seite stehen dazu kurze Chips (z. B. „tmux ✗ fehlt“). „Neu prüfen“ fragt neu ab. Bei Fremdhosts läuft die Prüfung per SSH, und die Details sagen, woran es hapert: „nicht erreichbar“, „Schlüssel fehlt auf dem Host“ oder „Fingerabdruck geändert“.

Die Prüfung nutzt `claude auth status --json` und übernimmt nur, ob angemeldet und bis wann. Kontodaten wie E-Mail werden nicht angezeigt. Ob das Abo aktuell aktiv ist, zeigt sich erst bei der Nutzung von Claude. Ist der Login abgelaufen oder fehlt er, meldet man sich auf dem Host mit `claude auth login` neu an.

## Profil

Unten in der Seitenleiste (Handy: Tab „Profil“): der **Anmeldename** (änderbar, die App verlangt dafür eine erneute Bestätigung; Passkeys und Passwort bleiben gültig), **Passwort ändern** (nur im Modus `password`), **Passkeys** und **Abmelden**.

## Docker-Container zum Testen

Hat ein Host nutzbares Docker (der Benutzer der App steht in der Gruppe `docker`, die Host-Details zeigen „Docker ✓“), erscheint auf seiner Seite der Reiter **Docker**. Dort startest du Test-Container aus Vorlagen, siehst sie mit Status und Ports und kannst sie stoppen, neu starten und entfernen (auf Wunsch samt Image). Drei Vorlagen sind eingebaut. Vor dem Start zeigt die App den vollständigen Befehl und warnt bei Optionen, die dem Container Zugriff auf den Host geben:

![Deploy-Dialog: der vollständige docker-run-Befehl, eine Warnung zu privilegierten Optionen und hinterlegten Host-Ports](docs/images/docker-deploy.png)


- **SessionHarbor (Pi OS, systemd):** Nachbau eines frisch installierten Raspberry Pi OS Lite mit SSH, Benutzer `pi` und sudo. Zum Ausprobieren der Installation von SessionHarbor, ohne einen echten Pi anzufassen. Der Container ist privilegiert (systemd braucht das) und lauscht auf allen Schnittstellen des Hosts. Neben SSH (22) ist auch Port 3100 veröffentlicht, damit du die frisch installierte App im Browser öffnen kannst.
- **Client-Host (nur SSH):** ein minimaler Debian-Host mit SSH, in den der Schlüssel der App schon eingetragen ist. Mit „Als Host hinzufügen“ kannst du ihn danach direkt als Fremdhost einrichten.
- **Server-OS (systemd, leer):** dasselbe Image wie die Vorlage oben, aber nur mit SSH (22) und ohne Port 3100, als Grundlage für alles andere. Benutzer `pi` mit sudo, App-Schlüssel und Einmal-Passwort wie bei den anderen.

![Einstellungen, Bereich Docker: die drei eingebauten Vorlagen mit Bearbeiten, Vorlage hinzufügen und Auf Voreinstellung zurücksetzen](docs/images/einstellungen-docker.png)

Vorlagen (Dockerfile oder Image, Ports, Umgebung, Zusatzoptionen) änderst du unter Einstellungen → Docker; „Zurücksetzen“ stellt die drei eingebauten wieder her. Gefährliche Zusatzoptionen (zum Beispiel `--privileged` oder `-v`) zeigt die App vor dem Start mit Warnung, zusammen mit dem vollständigen Befehl.

![Zugangsdaten nach dem Deployen: Benutzer pi und ein Einmal-Passwort mit der Schaltfläche Passwort kopieren](docs/images/docker-zugang.png)

- Wo eine Vorlage ein Passwort setzt, erscheint es **einmal** nach dem Start und wird nirgends gespeichert. Kopiere es sofort.
- Vorlagen speichern, zurücksetzen, einen Container starten und entfernen verlangen eine erneute Bestätigung (Passwort oder Passkey). Stoppen und Neustarten nicht.
- Die App verwaltet nur Container, die sie selbst angelegt hat (sie trägt eine Markierung). Andere Container auf dem Host siehst du in der Liste, aber ohne Knöpfe.
- Die Host-Ports vergibt Docker; nach einem Neustart des Containers können sie sich ändern. Ein als Host eingetragener Container muss dann angepasst werden.
- Docker-Zugriff ist Root-Zugriff auf den Host. Lies dazu [SECURITY.md](SECURITY.md).

## Sicherung

Auf der Host-Seite im Reiter „Sicherung“, jeweils für diesen Host:

- **Herunterladen:** JSON-Datei mit den Claude Code Sessions des Hosts (Name, Ordner, Autostart, Fortsetzen). Passwort, Passkeys, Login-Sitzungen, Host-Einstellungen und Projektordner sind nicht enthalten.
- **Einspielen:** Legt die Sessions aus der Datei auf diesem Host an. Vorhandene Namen und Namen laufender tmux-Sessions werden übersprungen, nichts wird überschrieben und nichts gestartet. Mit Autostart starten die Sessions beim nächsten Start der App (`systemctl --user restart session-harbor`). Ordner, die dann neu entstehen, sind noch nicht als vertraut markiert, Claude Code fragt einmal nach, das im Web-Terminal bestätigen.

Neuaufbau auf einem frischen Pi: installieren, Admin anlegen, Sicherung einspielen, Passkeys neu anlegen (danach bei Bedarf `login-mode passkey`, siehe „Anmeldung“), Fremdhosts neu hinzufügen. Die Datenbank `data/tmux-manager.db` enthält auch die Zugangsdaten und die Host-Schlüssel, sie gehört nicht in das Repository und nicht in eine geteilte Ablage.

## Entwicklung

Mitmachen, Entwicklungsumgebung, Tests und Hinweise zum Testen der Installation stehen in [CONTRIBUTING.md](CONTRIBUTING.md). Die Kurzfassung (Node ab 22.12):

```bash
npm install
npm run check   # Typprüfung
npm test        # Tests
npm run build
```

## Fehlersuche

- **Zuerst:** `npm run doctor` im Ordner der App prüft Voraussetzungen, Dienst und Konfiguration und nennt bei jedem Problem die Abhilfe.
- **Log:** `journalctl --user -u session-harbor -n 50 --no-pager`. Das Terminal protokolliert Öffnen, erste Ausgabe, Ende des tmux-Clients und beim Schließen die Zähler `bytesOut` und `messagesIn`.
- **Erreichbar?** `curl http://HOST:PORT/api/health` liefert `{"status":"ok"}`.
- **Proxy meldet 500:** Felder im Proxy-Eintrag prüfen (siehe oben). Meldet er 502, lauscht die App nicht auf der eingetragenen Adresse (`HOST` in der Konfiguration, danach Dienst neu starten).
- **Claude fragt im Terminal nach „Trust this folder?“:** Der Ordner ist nicht als vertraut eingetragen (z. B. ein bestehender Ordner oder ein eingespielter). Im Web-Terminal bestätigen, markiert ist zuerst „No, exit“, mit den Pfeiltasten auf „Yes, I trust this folder“ wechseln.
- **Session erscheint nicht in der Claude-App am Handy:** Im Terminal der Session nachsehen, ob Claude noch auf eine Frage wartet, und in den Host-Details prüfen, ob der Login gültig ist.
- **Passkey funktioniert nicht oder ausgesperrt:** Er muss über die Domain genutzt werden, unter der er angelegt wurde, nicht über die IP-Adresse. Als Rückfall auf dem Pi `npm run login-mode -w server -- password` (siehe „Anmeldung: … Notfall“).
- **Fremdhost „nicht erreichbar“, „Schlüssel fehlt auf dem Host“ oder „Fingerabdruck geändert“:** Erreichbarkeit und SSH-Dienst prüfen, den öffentlichen Schlüssel der App in `~/.ssh/authorized_keys` eintragen (Rechte 700/600), bzw. bei einem beabsichtigten Wechsel des Host-Schlüssels die Adresse in den Einstellungen bearbeiten und den neuen Fingerabdruck bestätigen. `npm run ssh-check -w server -- BENUTZER ADRESSE` auf dem Pi zeigt, woran es liegt.
- **Upload im Datei-Explorer scheitert mit 413 (oder „Request Entity Too Large“):** Der Proxy begrenzt die Anfragegröße. `client_max_body_size` im Proxy-Eintrag erhöhen (siehe „Reverse Proxy“). Meldet die App selbst „zu groß“, gilt `MAX_UPLOAD_BYTES`. Bricht ein langer Upload mittendrin ab, die Zeitgrenzen des Proxys erhöhen.
- **Alte Oberfläche nach einem Update:** Mit `Strg+F5` neu laden.
