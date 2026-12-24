# Architektur

**Deutsch** · [English](ARCHITECTURE.en.md)

Technische Übersicht für alle, die am Code arbeiten oder ihn verstehen wollen. Bedienung und Installation stehen in der [README](../README.md).

## Überblick

- **Server** (`server/`): Node.js 22, TypeScript, Fastify, SQLite (`node:sqlite`, kein natives Modul), `node-pty`. Baut in `server/src/app.ts` die Fastify-App und liefert das gebaute Frontend (`web/dist`) mit aus.
- **Frontend** (`web/`): React, Vite, TypeScript, xterm.js. Responsiv für Desktop und Handy.
- **Arbeitsweise:** npm workspaces. tmux und `node-pty` gibt es nicht auf jedem Entwicklungsrechner (z. B. nicht unter Windows). Alles, was davon abhängt, steckt hinter Schnittstellen (`TmuxDriver`, `SpawnPty`, `SshDeps`), damit die Logik mit Attrappen getestet werden kann.
- Konfiguration über Umgebungsvariablen bzw. die Datei `~/.config/session-harbor.env`, siehe README.

## Befehle

- Im Repo-Ordner: `npm run check` (Typprüfung beider Pakete), `npm test` (Vitest im Server), `npm run build`, `npm start`.
- Einzelner Test: `npm test -w server -- -t "Teil des Testnamens"`.
- Entwicklung: `npm run dev -w server` und `npm run dev -w web` (Vite leitet `/api` an Port 3100 weiter).
- Nur mit echtem tmux, node-pty bzw. SSH: `npm run tmux-check -w server`, `npm run pty-check -w server`, `npm run terminal-check -w server`, `npm run ssh-check -w server -- BENUTZER ADRESSE [PORT]`.
- Verwaltung: `npm run create-admin -w server -- NAME` (Admin anlegen oder Passwort zurücksetzen, interaktives Terminal), `npm run login-mode -w server -- status|passkey|password`.
- Installation und Diagnose: `scripts/setup.sh` (Einzeiler-fähiger Assistent: prüft, installiert Fehlendes nach Rückfrage über apt/nvm, schreibt die Konfiguration, ruft `install.sh` und `deploy.sh`, zeigt Adresse und Einrichtungscode; `--dry-run` zum Ansehen), `scripts/doctor.sh` (`npm run doctor`, prüft Voraussetzungen und den Zustand der Installation), `scripts/test-install.sh` (Docker, `test/install/Dockerfile`: frisches Debian 12 mit systemd und Benutzer `pi`, führt `setup.sh` zweimal aus und prüft das Ergebnis).
- Deploy auf dem Zielrechner: `scripts/deploy.sh` (pull, `npm ci`, Build, Dienstneustart, Health-Check; erzwingt Node ≥ 22), von Windows aus `scripts/deploy.ps1`. Ersteinrichtung: `scripts/install.sh`. **Immer im Ordner der laufenden Installation ausführen:** `install.sh` schreibt den Ordner in die Dienstdatei, aus einem anderen Ordner würde der Dienst dort mit leerer Datenbank starten.

## Anmeldung und Sitzungen

- **Ersteinrichtung im Browser** (`setup.ts`): Solange die Tabelle `users` leer ist, erzeugt der Server einen Einrichtungscode (Format `XXXXX-XXXXX`, 10 Zeichen aus einem Alphabet ohne verwechselbare Zeichen) und legt ihn nur in `DATA_DIR/setup-code` (0600) ab; das Installationsskript zeigt ihn an. `GET /api/auth/config` meldet `setupRequired`, die Anmeldeseite zeigt dann das Einrichtungsformular, `POST /api/auth/setup {code, username, password}` legt den ersten Benutzer an und meldet ihn an. Der Code wird vor dem Passwort-Hash verbraucht (nur eine Einrichtung gelingt), 5 Fehlversuche je Adresse sperren (kein gemeinsamer Zähler, den jemand füllen könnte), Vergleich zeitkonstant. Sobald es einen Benutzer gibt, antwortet der Weg mit 404 und die Datei wird gelöscht. `create-admin` auf dem Rechner geht weiterhin.

- Alles unter `/api/` außer `/api/health`, `/api/auth/login` und `/api/auth/config` verlangt eine Sitzung (`auth.ts`, onRequest-Hook). Zustandsändernde Anfragen und der WebSocket-Aufbau prüfen zusätzlich den Origin.
- **Rechte der App:** Die App startet Shells, tmux, ssh und Claude Code mit den Rechten ihres Benutzers, und die Host-Shell soll volle Rechte haben (auch `sudo`). Darum gibt es bewusst keine systemd-Sandbox: NoNewPrivileges, ProtectHome, PrivateTmp und ReadOnlyPaths würden `sudo`, den Zugriff auf die Projekte und den tmux-Socket in /tmp brechen. Die Grenze sind die Anmeldung, die erneute Bestätigung vor der Shell, vor dem Anlegen, Ändern, Scannen und Löschen von Hosts und der eigene Benutzer.
- Sitzungen: Cookie `sid` (HttpOnly, SameSite Strict, im Produktivbetrieb Secure; `INSECURE_HTTP=1` lässt Secure weg für den Heimnetzbetrieb ohne HTTPS, das schreibt `setup.sh` nur nach ausdrücklicher Wahl in die Konfiguration, der Start warnt im Log), in SQLite nur als SHA-256 gespeichert. Eine Sitzung gilt höchstens 14 Tage und verfällt nach 7 Tagen ohne Anfrage (`sessions.last_seen`, höchstens alle 5 Minuten geschrieben; ein offenes Terminal hält sie über `sessionValid` am Leben; Bestandszeilen ohne Wert zählen ab der Anmeldung). Passwörter mit scrypt (`password.ts`), mindestens 12 Zeichen. Sperre: 5 Fehlversuche je Adresse (und Benutzer), 15 Minuten. Last ohne Anmeldung: `POST /api/auth/login` prüft höchstens 2 Passwörter gleichzeitig (scrypt, `limiter.ts`, 6 Wartende, sonst 429 ohne Zählung), dazu höchstens 30 Versuche je Adresse in 15 Minuten unabhängig vom Namen. Die Sperr-Tabelle (`lockout.ts`) wird ab 1000 Einträgen von abgelaufenen bereinigt und ist auf 20 000 begrenzt; beim Kürzen fallen zuerst Einträge mit nur einem Fehlversuch weg.
- Datenbank: `data/tmux-manager.db` (oder `DATA_DIR`), Migrationen in `db.ts` (nur hinten anhängen). `db.ts` lädt `node:sqlite` per `createRequire`, weil Vitest 2 das Präfix `node:` abschneidet.
- **Adressen und Kopfzeilen** (Härtung nach dem Audit): Alle Zähler und Sperren je Adresse nutzen `addressKey()` (`address.ts`): IPv4-gemappte IPv6-Adressen zählen als IPv4, übrige IPv6 als ihr /64-Netz; das Log behält die echte Adresse. `TRUSTED_PROXIES` behält die Voreinstellung (lokales Netz); fehlt es und lauscht die App nicht nur auf Loopback, warnt der Start im Log (`proxyWarning`). `securityHeaders.ts` setzt per `onSend`-Hook auf jede Antwort `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` und eine CSP (`script-src 'self'`, Stile mit `'unsafe-inline'` wegen xterm.js, `frame-ancestors 'none'`); unter `/api/` zusätzlich `Cache-Control: no-store`. Was eine Route selbst setzt, bleibt. `CSP_MODE` (`enforce` Voreinstellung, `report-only`, `off`; unbekannte Werte gelten als `enforce`) schaltet nur die CSP um. HSTS setzt der Proxy.
- **Passkeys** (WebAuthn, `passkeys.ts`, `@simplewebauthn/server`): Registrierung nur mit Sitzung, mehrere Geräte, einzeln entfernbar; Anmeldung ohne Benutzername (auffindbare Anmeldedaten, Nutzerprüfung erforderlich). Herausforderungen liegen nur im Speicher (5 Minuten, einmalig). Die der Anmeldung (ohne Sitzung) sind je Adresse auf 20 und insgesamt auf 2000 begrenzt, die älteste derselben Adresse weicht, bei voller Gesamtgrenze die älteste der Adresse mit den meisten; die von angemeldeten Personen (Anlegen, Bestätigen) höchstens 200. Eine Anmeldung ohne passende Herausforderung zählt nicht in die Sperre. `POST /api/auth/passkey/login/options` ist auf 30 Anfragen je Adresse und Minute begrenzt (429). RP-ID und Origin stammen aus dem geprüften Origin-Header, ein Passkey gilt also nur unter der Domain, unter der er angelegt wurde (unter `localhost` nur mit Hostnamen, nie mit IP).
- **Anmeldeart** (`loginMode.ts`, Tabelle `settings`, Schlüssel `login_mode`): `password` (Passwort und Passkey) oder `passkey` (nur Passkey). Umgestellt wird nur auf dem Server per `login-mode`, nie über die App. `passkey` wird verweigert, solange kein Passkey existiert, und beendet alle Sitzungen. Im Modus `passkey` antworten Anmeldung, Passwort ändern und Passwort-Bestätigung mit 404; die erneute Bestätigung vor der Host-Shell läuft dann per Passkey (`/api/auth/reauth/passkey/…`). Passkey anlegen oder entfernen verlangt dann ebenfalls eine frische Bestätigung (sonst 403 `reauth`); der letzte Passkey lässt sich nicht entfernen.
- **Anmeldename ändern:** `PATCH /api/auth/me` (Regel `USERNAME_RE` in `users.ts`), mit frischer Bestätigung. Passkeys referenzieren die Benutzer-ID, bleiben also gültig.
- **Passwort ändern:** `POST /api/auth/password`, verlangt das aktuelle Passwort, beendet alle anderen Sitzungen.

## Claude Code Sessions (tmux)

- Tabelle `tmux_sessions` (nicht zu verwechseln mit den Login-`sessions`), Logik in `tmuxSessions.ts`, tmux-Zugriff nur über das Interface `TmuxDriver` (`tmux.ts`, `execFile`, nie über eine Shell; Tests nutzen `FakeTmux` aus `testSupport.ts`).
- Gestartet wird `claude --remote-control NAME` im Ordner `PROJECTS_DIR/ORDNER`. `--continue` kommt ab dem zweiten Start dazu und nur bei „fortsetzen“. Bestehende tmux-Sessions, die nicht aus der App stammen, werden nie verwaltet (gleicher Name → 409).
- „Vorhandenes Projekt übernehmen“: der Ordner muss existieren (sonst 409), der erste Start nutzt `--continue`. Die App legt nie einen bestehenden Ordner neu an und ändert seinen Inhalt nicht.
- Neu angelegte Ordner (nur wenn die App sie selbst erzeugt hat) trägt `trust.ts` in `~/.claude.json` als vertraut ein (`projects[PFAD].hasTrustDialogAccepted = true`, atomar, nur dieses Feld; bei unerwarteter Form bleibt die Datei unberührt). Auf Fremdhosts passiert das nicht.
- Der Dienst läuft mit `KillMode=process`, damit ein App-Neustart den tmux-Server nicht beendet. `deploy.sh` ruft dafür `install.sh` bei jedem Deploy auf.
- Autostart: beim Start der App legt `autostartAll` fehlende Autostart-Sessions an. Ist tmux nicht erreichbar, steht ein Fehler im Log, und die App startet trotzdem.
- `GET /api/sessions` merkt sich die Liste der laufenden tmux-Namen 3 s (`listCacheMs`). Das gilt nur für die Anzeige: Anlegen, Starten, Stoppen, Neustarten und Löschen fragen tmux immer frisch ab, damit nie eine fremde oder laufende Session falsch eingeschätzt wird. Nicht auf diese Pfade ausweiten.

## Dateien je Claude Code Session

Der Datei-Explorer arbeitet im Projektordner einer Session (Button „Dateien“ in der Zeile). Stand: lokal (dieser Pi) und auf Fremdhosts per SSH samt ZIP-Download umgesetzt; der Button ist nur gesperrt, solange der Host nicht erreichbar ist (Status „unbekannt“).

- `server/src/filesPath.ts`: Pfad- und Namensregeln (`parseRel`, `parseName`, `joinRel`, `isPartName`), Fehlertyp `FilesError` mit Codes. Reine Funktionen ohne Dateizugriff.
- `server/src/localFiles.ts`: `SessionFiles` für den lokalen Projektordner (list, read, stat, write, mkdir, rename, remove, archive).
- `server/src/remoteFiles.ts`: dieselbe Schnittstelle für Fremdhosts per SSH (feste Skripte, Eingaben nur als gequotete Argumente). Der Host braucht Linux mit POSIX-sh und GNU-Werkzeugen (`realpath`, `find -printf`/`-ignore_readdir_race`, `stat -c`, `ln -T`, `mv -T`, `head -c`, für das ZIP GNU `tar`) und `/proc`; auf BusyBox-Hosts oder ohne `/proc` scheitern die Aktionen mit `ioError`.
- `server/src/zip.ts`: ZIP-Schreiber als Strom und Tar-Leser (`readTarEntries`). Das ZIP eines Fremdhosts entsteht so: ein ssh-Aufruf listet die Auswahl (Namen, Größen, Zeiten, Lesbarkeit; die Grenzen gelten schon beim Empfang, die Leerlauffrist je Datenstück), dann packt ein zweiter Aufruf die Dateien mit GNU `tar`, in Läufen zu höchstens 6 Ordnern und 500 Namen: Jeder Ordner wird einmal geöffnet und über `/proc/self/fd` gegen die Wurzel geprüft (Linux mit `/proc` nötig), und tar packt aus genau diesem geöffneten Ordner (`-C /proc/self/fd/N`, `--no-recursion`, `--hard-dereference`, `-f -`, Namen mit `./` vor jedem Namen, nie als Option; `TAR_OPTIONS` und `TAPE` des Hosts werden vorher gelöscht). Der Leser prüft Namen, Größen und die Zahl der Einträge je Lauf. Die Antwort der Liste ist nach oben begrenzt (Feld 8 KiB, Gesamtgröße 64 MiB, Zahl der Funde), die Liste hat eine Gesamtfrist, und beim Schließen des Stroms wird der gerade laufende ssh-Prozess sofort beendet. Messung auf dem Pi: 600 Ordner mit je einer Datei brauchen etwa 0,75 s (vorher mit einem tar je Ordner 6,4 s). Wird ein schon geöffneter Ordner oder einer seiner Elternordner danach gegen einen Symlink getauscht, ändert das nichts am Packen aus dem geprüften Ordner; ein noch nicht geöffneter Ordner wird erst beim Öffnen geprüft und scheitert mit `outsideRoot`, wenn er inzwischen nach draußen führt. Der Server packt den Tar-Strom Datei für Datei als ZIP um. Fail closed: Ändert sich eine Datei nach der Liste (gelöscht, nicht mehr lesbar, andere Größe, gekürzt, gewachsen, durch Link oder FIFO ersetzt, Ordner nicht mehr unter der Wurzel, Exit-Code von tar ≠ 0), bricht der Strom ab und das Verzeichnis am Ende wird nie geschrieben. Das ist ein bewusster Unterschied zu lokal (dort entfällt Gelöschtes, Gekürztes kommt mit den gelesenen Bytes ins ZIP): Ein Download lässt sich wiederholen, ein stiller Datenfehler nicht. Schließt der Browser den Strom, wird tar sofort beendet.
- `server/src/filesRoutes.ts`: HTTP-Schnittstellen, Platzvergabe für Datenströme, Leerlaufüberwachung, Log. Konfiguration `maxUploadBytes` (`config.ts`, Variable `MAX_UPLOAD_BYTES`).
- `web/src/Files.tsx`: das Blatt mit Liste, Auswahl und Upload-Anzeige.
- `web/src/FilesDialogs.tsx`: Brotkrumen und Dialoge (Name, Löschen, Verschieben, Konflikt beim Hochladen).
- `web/src/useUploads.ts`: Hook, der die Upload-Warteschlange abarbeitet.
- `web/src/filesModel.ts`: reine Hilfsfunktionen (Pfade, Auswahl, Adressen, Zustand der Warteschlange).
- `web/src/filesApi.ts`: Aufrufe der Schnittstellen, Upload mit Fortschritt, Start eines Downloads mit Vorprüfung.

| Route | Zweck |
| --- | --- |
| `GET /api/sessions/:id/files?path=` | Inhalt eines Ordners; `skipped` zählt Einträge mit ungültigen Namen; auf Fremdhosts höchstens 100 000 Einträge (413 `files.tooManyEntries`) |
| `GET /api/sessions/:id/files/download?path=` | eine Datei |
| `GET /api/sessions/:id/files/archive?path=…` | ZIP aus einem Ordner oder aus einer Auswahl (bis 100 Pfade) |
| `PUT /api/sessions/:id/files/upload?path=&name=&overwrite=1` | eine Datei als Strom (`application/octet-stream`) |
| `POST /api/sessions/:id/files/mkdir` | Ordner anlegen |
| `POST /api/sessions/:id/files/rename` | umbenennen oder verschieben (`from`, `to`) |
| `POST /api/sessions/:id/files/delete` | Einträge löschen (`paths`, bis 100) |

Alle Routen verlangen die Anmeldung; die ändernden prüfen zusätzlich den Origin. Fehler kommen als `{error, code}` mit `files.*`.

**Pfadsicherheit**

- Der Browser schickt nur Pfade relativ zum Projektordner. Die Wurzel kommt immer aus der Datenbank (Session → Host und Ordner), nie aus der Anfrage.
- `parseRel` zerlegt den Pfad in Teile: kein führendes oder doppeltes `/`, kein `.` oder `..`, keine Steuerzeichen und kein `\`, höchstens 255 Bytes je Teil und 4096 Zeichen insgesamt.
- Die Eltern jedes Pfads werden Teil für Teil aufgelöst und müssen unter der echten Wurzel bleiben (sonst 403 `outsideRoot`). Das letzte Teil wird nie verfolgt. Nur Lesen und Auflisten folgen einem Symlink, und nur wenn sein Ziel unter der Wurzel liegt; Löschen entfernt nur den Link. Ins ZIP kommen nur Dateien und Ordner; Symlinks, Sonderdateien und ausgeblendete Namen werden übersprungen.
- Kein stilles Überschreiben: Upload und Umbenennen scheitern bei vorhandenem Namen mit 409 `files.exists`. Nur `overwrite=1` ersetzt eine Datei, das Frontend fragt vorher nach.
- Uploads gehen in eine Datei `.NAME.part-ZUFALL` im Zielordner und werden erst am Ende atomar an ihren Namen gesetzt (ohne Überschreiben per `link` + `unlink`, mit Überschreiben per `rename`, dann mit den Rechten der ersetzten Datei). Bei Fehler oder Abbruch wird die Teildatei gelöscht. Dateien dieser Form blendet die Liste aus.
- Die Wurzel selbst lässt sich nicht umbenennen oder löschen (400 `rootForbidden`), ein Ordner nicht in sich selbst verschieben.

**Obergrenzen**

- Upload: `MAX_UPLOAD_BYTES` je Datei, Standard 200 MB. Geprüft an `Content-Length` und beim Schreiben (413 `files.tooLarge`).
- ZIP: höchstens 5000 Dateien und 2 GiB (`ARCHIVE_LIMITS`), unkomprimiert („store“) und ohne ZIP64. Das ist Absicht: Mit höchstens 2 GiB je ZIP reichen 32-Bit-Felder. Geprüft wird vor dem ersten Byte und beim Packen noch einmal mit den wirklichen Größen.
- ZIP, während jemand im Projekt arbeitet: Jede Datei wird erst geöffnet, wenn sie an der Reihe ist, und höchstens bis zu ihrer Größe in diesem Moment gelesen. Wächst sie, fehlt der Zuwachs; wird sie kürzer, zählt das Gelesene; ist sie inzwischen gelöscht, entfällt der Eintrag. Das ZIP bleibt gültig, ist aber keine Momentaufnahme des Ordners.
- Downloads und ZIPs tragen `X-Accel-Buffering: no`: Sonst puffert nginx bis 1 GB und liest dann nicht weiter, und die Leerlauf-Grenze beendet große Übertragungen.
- Höchstens 6 gleichzeitige Datenströme (Downloads und Uploads zusammen), darüber 429 `files.busy`.
- 60 s ohne ein Byte beenden die Übertragung (Leerlauf-Zeitgrenze am Socket, `FILES_IDLE_MS`); der Platz wird frei, die Teildatei gelöscht. Auf Fremdhosts gilt dieselbe Frist für den ssh-Prozess (`FILES_IDLE_MS`) und für das Warten auf eine Antwort in der Dateischicht; die kurzen Einzelbefehle (stat, mkdir, Umbenennen, Schreiben von Teilschritten) haben wie alle Sitzungsbefehle 20 s (`SESSION_CMD_TIMEOUT_MS`). Löschen mehrerer Einträge ist ein einziger ssh-Aufruf (`removeMany`, Pfade über stdin, je Pfad dieselben Prüfungen wie beim einzelnen Löschen); Fehler im Log nennen Werkzeug und Art (nie Pfade, Adressen oder Schlüssel), z. B. „tool missing on host“.

**Log:** je Vorgang Aktion, Session, Host, Benutzer, relativer Pfad, bei Übertragungen Bytes und ob sie vollständig waren. Nie Inhalte; ein Abbruch durch Leerlauf erscheint als Warnung.

## Web-Terminal

- Web-App (PWA): `web/public/manifest.webmanifest` (standalone, Farben `#0b0b0b`, Symbole `icon-192.png`, `icon-512.png` und `icon-maskable-512.png`, aus dem Symbol von `docs/images/logo.png` gerendert), verlinkt in `web/index.html`; Vite kopiert alles nach `web/dist`, der Server liefert es ohne Anmeldung aus. Chromium erkennt die App ohne Service Worker als installierbar (mit `Page.getInstallabilityErrors` geprüft), deshalb gibt es keinen: ein Service Worker mit Zwischenspeicher würde nach Deploys alte Dateien ausliefern und dem Hinweis „Neu laden“ widersprechen. Der Knopf „Als App installieren“ (`web/src/install.ts`, `useInstall`) hängt am Browser-Ereignis `beforeinstallprompt`, das das Modul schon beim Laden der App abfängt; erscheint der Knopf nicht, zeigt die Karte einen Hinweis auf das Browser-Menü.
- Version: `scripts/version.mjs` (läuft als erster Schritt von `npm run build`) schreibt `version.json` im Repo-Ordner (gitignored): `version` = `MAJOR.MINOR` aus dem Feld `version` der Wurzel-`package.json` (von Hand) plus PATCH = `git rev-list --count HEAD`, dazu `commit` und `builtAt`. Ohne Git oder in einem flachen Klon ist die Zahl unbekannt, dann `MAJOR.MINOR.0-dev`. Vite setzt die Datei als `__APP_VERSION__` ins Frontend (`web/src/version.ts`), der Server liest sie beim Start (`versionInfo.ts`) und liefert sie hinter der Anmeldung als `GET /api/version`. Das Frontend fragt sie beim Start, beim Zurückkehren in den Tab und alle 10 Minuten und zeigt „Neu laden“, wenn der Commit des Servers nicht zu dem der geladenen Seite passt. MAJOR.MINOR erhöht man in der `package.json` (auch in `package-lock.json`, Wurzeleintrag), wenn eine größere Funktion fertig ist.
- Anzeigename einer Session: Spalte `tmux_sessions.display_name` (Migration 8, NULL = tmux-Name), `PATCH /api/sessions/:id` mit `{displayName}` (höchstens 60 Zeichen, keine Steuerzeichen, leer oder null setzt zurück; Code `sessions.displayNameInvalid`). Die Kennung bleibt der tmux-Name (Start, Terminal, Autostart, Fortsetzen nutzen ihn). Frontend: `sessionLabel()` in `useSessions.tsx` überall, wo ein Name angezeigt wird; `RenameSession.tsx`. Die Sicherung enthält `displayName` als optionales Feld (Version bleibt 1).
- Trennen: In `TerminalView` und `HostShell` baut „Trennen“ das `TerminalCore` ab (WebSocket zu) und setzt eine Sperre gegen das automatische Wiederverbinden, bis „Neu verbinden“ gedrückt wird.
- WebSocket `/api/sessions/:id/terminal` (`terminal.ts`), hinter Anmeldung und Origin-Prüfung. Pro Verbindung startet `node-pty` `tmux -u attach-session -t =NAME`; Schließen beendet nur diesen tmux-Client.
- Protokoll: Server → Browser Rohtext; Browser → Server JSON `{type:"input",data}` oder `{type:"resize",cols,rows}`, alles andere schließt mit 4400. Eigene Close-Codes: 4401 (nicht bestätigt), 4404 (unbekannt), 4409 (läuft nicht), 4410 (Host nicht erreichbar), 4429 (zu viele Terminals, max. 8). Der gemeinsame Kern von Terminal und Shell liegt in `ptyBridge.ts`, im Frontend in `TerminalCore.tsx`. Die Obergrenze gleichzeitiger Verbindungen wird vor dem Warten auf tmux belegt und bei Abbruch sofort freigegeben.
- `web/vite.config.ts` setzt `build.target: "es2022"` wegen `@xterm/xterm` 6.0.0 (bei es2020 entsteht ein `ReferenceError` in `InputHandler.requestMode`, xtermjs/xterm.js#5800). Nicht zurückdrehen, solange xterm 6.0.0 im Einsatz ist.
- Frontend: `TerminalView.tsx` (xterm.js, Wiederverbinden mit Backoff, Tastenleiste mit Strg-Umschalter). xterm startet erst nach dem Laden von JetBrains Mono, weil es die Zeichenbreite beim Öffnen misst.

## Hosts und SSH

- Tabelle `hosts` (Name, Adresse, Port, Benutzer, `known_hosts`, Projektordner, Claude-Pfad), Logik in `hosts.ts`, SSH-Grundlagen in `ssh.ts` (Eingabeprüfung, reine Funktion `sshArgs`, Fingerabdruck, `SshDeps` austauschbar, Tests mit `FakeSsh`, in Tests nie echtes ssh). Der lokale Host hat die ID `pi`.
- Schlüsselpaar der App: `DATA_DIR/ssh/id_ed25519` (ed25519, ohne Passphrase, 0600), wird beim ersten Bedarf erzeugt. known_hosts je Host unter `DATA_DIR/ssh/known_hosts/ID`, aus der Datenbank geschrieben. Schlüsselmaterial von Hosts kommt nie aus dem Browser: beim Anlegen holt der Server die Schlüssel selbst und speichert nur, wenn der bestätigte Fingerabdruck dabei ist.
- ssh immer mit `-F /dev/null`, `IdentitiesOnly`, `IdentityAgent=none`, `StrictHostKeyChecking=yes`, `BatchMode=yes`, ohne Agent und X11, Ziel nach `--`. Adresse nur IPv4 oder DNS-Name.
- Prüfung eines Hosts (`GET /api/hosts/:id/info`, 5 s Zwischenspeicher): ein ssh-Aufruf `sh -s` mit festem Skript über stdin; `connection`: `ok | unreachable | hostkey | auth`. Von `claude auth status --json` werden nur `loggedIn` und `loginExpiresAt` übernommen (`parseLogin` in `host.ts`).
- Docker in der Prüfung (`HostInfo.docker`: `installed`, `version`, `path`, `usable`, `hintCode`): „nutzbar“ heißt, dass `docker info --format '{{.ServerVersion}}'` mit dem Benutzer der App erfolgreich läuft (Zeitlimit 10 s; Pi in `collectHostInfo`, Fremdhosts im Prüfskript mit den Zeilen `DOCKER_*`). Der Fehlertext wird nur über `classifyDockerError` einem Code zugeordnet (`dockerPermission`, `dockerDaemon`, `dockerOther`, Zeitlimit zählt als `dockerDaemon`) und nie weitergegeben. Im Frontend zeigt der Chip „Docker ✓“ bzw. „Docker ✗ nicht nutzbar“ (kein Chip ohne Docker), die Details nennen den Grund, und der Reiter „Docker“ (`HostDocker.tsx`, vorerst nur ein Gerüst) erscheint nur bei nutzbarem Docker.
- Sessions auf Fremdhosts: alles, was vom Host abhängt, steckt in einem `SessionTarget` (`sessionTargets.ts`: tmux-Treiber, Claude-Pfad, Ordner anlegen, Befehl für `tmux attach`). Fremdhosts nutzen `sshTmuxDriver`: alle Befehle per `ssh … HOST 'BEFEHL'`, jeder Wert mit `shq` in einfache Anführungszeichen gesetzt. Sessions auf Fremdhosts nur, wenn der Host erreichbar ist und tmux und Claude Code installiert sind. Ein langsamer oder toter Fremdhost bremst die Liste nicht (`remoteListWaitMs`, Status `unbekannt`).
- Host bearbeiten: Ändern sich Adresse oder Port, verlangt der Server einen bestätigten Fingerabdruck (409 `fingerprintRequired`). Der Projektordner lässt sich nur ändern, solange der Host keine Sessions in der App hat. Der lokale Host ist ebenfalls bearbeitbar (Name, Projektordner, Claude-Pfad; Werte liegen in `settings` und gelten vor `PROJECTS_DIR`/`CLAUDE_BIN`, `localHost.ts`).

## Host-Shell

- WebSocket `/api/hosts/:id/shell` (`shell.ts`). Lokal startet `node-pty` die Login-Shell des App-Benutzers, bei Fremdhosts `ssh -tt`. Vorher muss die Person sich erneut bestätigt haben (5 Minuten, nur im Speicher je Sitzung); sonst Close-Code 4401. Höchstens 4 Shells gleichzeitig. Im Log stehen nur Öffnen und Schließen (Host, Benutzer, Adresse, Dauer, Bytes), keine Eingaben.

## Sicherung und Host-Anzeige

- `backup.ts`: `GET /api/config/export?host=ID` liefert eine JSON-Datei (`format: tmux-manager-config`, `version: 1`; nur Name, Ordner, Autostart, Resume je Session), `POST /api/config/import?host=ID` legt daraus Sessions an. Nichts wird überschrieben oder gestartet, Namen aus der Datenbank oder aus laufendem tmux werden übersprungen.
- `host.ts`, `GET /api/host`: tmux und Claude Code (Version, Pfad), Linux-Benutzer, Login-Status von Claude (`execFile`, 10 s Zeitlimit; nur `loggedIn` und `loginExpiresAt`). Ergebnis 5 s zwischengespeichert, Abhängigkeiten über `HostDeps` austauschbar.

## Palette und Zwischenablage

- **Palette:** Tabelle `palette` (je Benutzer, Reihenfolge in `position`), `server/src/palette.ts` mit `GET /api/palette` und `PUT /api/palette` (ersetzt die ganze Liste atomar; höchstens 100 Einträge, Beschriftung bis 60 und Text bis 2000 Zeichen, Steuerzeichen außer Tabulator und Zeilenumbruch werden abgelehnt, weil sie beim Einfügen wie Tastendrücke wirken würden). Frontend: `PaletteSheet.tsx` (Blatt im Terminal), `PaletteEditor.tsx` (Verwaltung in den Einstellungen), `paletteApi.ts`, `paletteEdit.ts` (reine Hilfen). Die Texte liegen unverschlüsselt in der Datenbank, Schlüssel und Passwörter gehören dort nicht hin.
- **Zwischenablage im Terminal:** `ClipboardSheet.tsx` und die Tastenleiste in `TerminalCore.tsx`. „Text kopieren“ zeigt den Bildschirmtext zum Markieren (umbrochene Zeilen werden zusammengefügt, `terminalGestures.ts`), „Einfügen“ sendet Text per `term.paste`. Ein senkrechter Wisch wird zu Mausrad-Ereignissen, sobald tmux die Maus anfordert.

## Frontend

`main.tsx` (Anmeldestatus, wählt den Bildschirm), `router.ts` (Adressen nach dem `#`), `useSessions.tsx` und `useHosts.tsx` (gemeinsame Listen), `Shell.tsx` (Seitenleiste am Desktop, Tab-Leiste am Handy), `HostScreen.tsx` (Reiter eines Hosts), `TerminalView.tsx`, `Login.tsx`. Schriften (Manrope, JetBrains Mono) kommen über `@fontsource` aus dem Bundle, nicht von einem Drittanbieter. Unschärfe (`backdrop-filter`) nur auf großen Flächen, der Terminalbereich bleibt deckend. Status steht immer auch als Text.

**Seitenleiste** (`Shell.tsx`, Stile in `styles.css`): Dashboard, die Kategorien „Hosts“ und „Claude Code“ (Symbol, Titel, Pfeil, `GroupHead`; Unterpunkte mit kleinem Punkt, bei Sessions grün für „läuft“), unten Einstellungen und Profil. Eingeklappt (`.shell.rail`, Strg+B oder Griff am Rand, Wahl in `localStorage` unter `sh-nav-rail`, unter 1100 px von selbst) bleibt ein Symbol je Bereich und es werden keine Unterpunkte gezeichnet; ein Klick auf ein Kategorie-Symbol klappt die Leiste auf und öffnet die Kategorie. Die Hinweise beim Überfahren (`data-tip`) liegen über dem Inhalt: Die Seitenleiste hat `z-index: 30` (unter Dialogen mit 50), weil Glasflächen und Terminal im Inhalt eigene Ebenen bilden. Am Handy markiert die Tab-Leiste „Claude Code“ auch auf den Reitern Sessions und Neu eines Hosts.

**Schaltflächen** (`.btn` in `styles.css`): Glas-Look mit weicher Fläche, Innenlicht und Hover-Effekt (anheben, aufhellen, Schatten; bei „Bewegung reduzieren“ ohne Animation), Varianten `btn-primary` (Limette), `btn-danger`, `btn-ghost`, `btn-icon`. Symbole kommen aus `BtnIcon.tsx` (`<Ico name="…" />`, Strichsymbole mit `currentColor`, rein dekorativ). In den Kopfzeilen von Terminal und Shell und beim „Dateien“-Knopf der Session-Zeile zeigt das Handy nur das Symbol (`.btn-label` ist dort ausgeblendet, der Name bleibt als `aria-label` bzw. `title`).

**Symbole der App:** `web/public/` enthält `favicon.png`/`favicon.ico` und `icon-192.png`/`icon-512.png` mit transparentem Hintergrund, `apple-touch-icon.png` ebenfalls (iOS legt Schwarz dahinter) und `icon-maskable-512.png` mit dunklem Hintergrund (`#0b0b0b`), weil Android sonst Weiß hinter das Symbol legt. Die Adressen in `index.html` und `manifest.webmanifest` tragen `?v=N`; bei neuen Symbolen N erhöhen, damit Browser und installierte Apps sie neu laden.

Begriffe in der Oberfläche: Was die App startet, heißt **Claude Code Session**, „Shell“ ist das Host-Terminal; tmux steht nur in den Host-Details und als Hinweis, wenn es fehlt.

## Sprachen

Die Oberfläche ist zweisprachig (Englisch und Deutsch). Kommentare und Tests sind deutsch. Die Doku gibt es in beiden Sprachen: `README.md`/`README.en.md`, `CHANGELOG.md`/`CHANGELOG.en.md`, `CONTRIBUTING.md`/`CONTRIBUTING.en.md`, `SECURITY.md`/`SECURITY.en.md` und diese Datei/`ARCHITECTURE.en.md`. Wer eine ändert, ändert die andere mit.

- Wörterbücher: `web/src/locales/en.ts` (Vorlage, legt die Schlüssel fest) und `de.ts`.
- `web/src/i18n.ts` wählt die Sprache: gespeicherte Wahl (`localStorage`, Schlüssel `lang`), sonst Browsersprache, sonst Englisch. `LanguageContext.tsx` stellt `useT()` bereit; jede Komponente mit sichtbarem Text ruft es auf.
- `web/src/errors.ts`: `describeError` (Serverfehler anzeigen), `hintText` (Hinweise der Host-Prüfung) und `codeText`.
- Serverfehler haben die Form `{error, code, params?}` und werden über `sendError` (`server/src/errors.ts`) gesendet; `error` ist der englische Rückfalltext, `code` der Schlüssel `err.<code>` im Wörterbuch, `params` füllt Platzhalter. Die Hinweise der Host-Prüfung tragen einen `hintCode`, der englische `hint` bleibt als Rückfall.
- Tests: Parität der Wörterbücher (`locales.test.ts`), Vollständigkeit der Fehlercodes und Hinweise, und `germanText.test.ts` (kein deutscher Text in den Quelldateien von `web/src`).
- Regel: Neue Texte kommen immer in beide Wörterbücher.

## Bekannte Einschränkungen

- Ohne erreichbares tmux liefert `GET /api/sessions` 500, die Oberfläche zeigt dann dauerhaft „lade …“.
- Die Installationsanleitung ist auf Raspberry Pi OS (Debian 12, aarch64) erprobt, nicht auf anderen Distributionen.
- Pi-Skripte (`create-admin`, `login-mode`, `ssh-check`) und Server-Logs bleiben deutsch; `ssh-check` gibt den englischen `hint` aus.
- Sessions auf Fremdhosts sind mit Attrappen getestet, nur teilweise gegen echte Hosts.
- Dateien auf Fremdhosts: Bricht der ZIP-Strom nach den ersten Bytes ab (Datei während des Packens geändert), kann die Probe das nicht vorab sehen; der Browser meldet dann einen fehlgeschlagenen Download, der Hinweis dazu (`files.zipHintRemote`, unter den Aktionsknöpfen des Datei-Blatts, nur für Sessions, die nicht auf dem Pi liegen) rät zum erneuten Herunterladen.
- Dateien, TOCTOU: Node hat kein `openat`. Zwischen Prüfung und Zugriff kann ein anderer Prozess einen Pfad austauschen. Ausnutzbar ist das nur von einem Prozess desselben Linux-Benutzers, der ohnehin dieselben Rechte hat; `O_NOFOLLOW` beim Lesen verkleinert das Fenster.
- Dateien: Nach einem Absturz des Servers mitten im Upload oder einer abgerissenen ssh-Verbindung während des Uploads (das Aufräumen braucht denselben Host) bleibt eine `.NAME.part-…`-Datei liegen. Sie ist in der Liste unsichtbar und muss von Hand gelöscht werden.
- Dateien: Die Vorprüfung eines Downloads ist ein vollständiges `GET`, das das Frontend nach den Kopfzeilen abbricht; danach startet der eigentliche Download. Eine ZIP-Auswahl wird also zweimal durchlaufen, und Vorprüfung und Download belegen je einen der 6 Plätze für Datenströme.
- Dateien: Am echten Handy ist der Explorer noch nicht geprüft (nur im Desktop-Browser).
