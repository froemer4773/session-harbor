# Datei-Explorer je Claude Code Session (Design)

Stand: 2026-12-23. Status: freigegeben.

## Absicht

Der Nutzer muss Dateien in das Projektverzeichnis einer Claude Code Session bringen (z. B. PRDs) und Dateien daraus holen
(Ergebnisse, Codeschnipsel, Bilder, Artefakte, beliebig, auch aus Unterordnern). Das soll in der Zeile jeder Session
auf jedem Host (Pi und Fremdhosts) im Browser gehen, am Desktop und am Handy, ohne zusätzlichen SSH-/SFTP-Client.

## Ziele

- Button „Dateien“ in der Session-Zeile (neben „Öffnen“), öffnet ein Blatt (`Sheet`) mit einem Datei-Explorer
  ab dem Projektordner der Session.
- Ordnerbaum durchklicken (Pfadleiste mit Brotkrumen), Dateien und Ordner mit Größe und Änderungsdatum.
- Herunterladen: einzelne Dateien; Ordner als ZIP; mehrere ausgewählte Einträge als ein ZIP.
- Hochladen: mehrere Dateien auf einmal in den geöffneten Ordner (Dateiauswahl und Ziehen auf das Blatt).
- Neuer Ordner, Umbenennen, Verschieben (innerhalb des Projektordners), Löschen, Mehrfachauswahl.
- Gleiche Funktion lokal und auf Fremdhosts.
- Zweisprachige Oberfläche (`en.ts`/`de.ts`), Serverfehler mit `code` über `sendError`.

## Nicht-Ziele und Anti-Ziele

- Kein Zugriff außerhalb des Projektordners der Session, nie (auch nicht über `..`, Symlinks, absolute Pfade).
- Kein Bearbeiten oder Vorschauen von Dateiinhalten im Browser (nur Herunterladen).
- Kein Kopieren, keine Rechteverwaltung, keine Suche, kein Teilen per Link.
- Kein stilles Überschreiben: Zielname existiert schon → 409, die Oberfläche fragt nach (überschreiben / anderer Name / abbrechen).
- Kein neuer Dienst und keine neue Software auf Fremdhosts (nur `sh`, `ls`/`find`, `cat`, `mv`, `rm`, `mkdir`, `tar`).
- Ein Misserfolg wäre: Datei außerhalb des Projekts les- oder schreibbar, oder halb geschriebene Uploads, die als fertige Datei erscheinen.

## Randbedingungen aus dem Bestand

- Alles unter `/api/` verlangt Sitzung; ändernde Anfragen prüfen den Origin (wie bisher).
- Was von Host/ssh abhängt, steht hinter Schnittstellen (`SessionTarget`, `SshDeps`); Vitest startet nie echtes ssh. Neue Logik
  braucht Attrappen (`FakeSsh`, Dateisystem in temporärem Ordner für die lokale Variante).
- `SshDeps.run` puffert die Ausgabe (256 KB, String). Für Datei-Streams reicht das nicht: es braucht eine zweite
  Methode `spawn(args)`, die einen Kindprozess mit stdin/stdout-Streams liefert (in Tests austauschbar).
- ssh-Aufrufe immer über `sshArgs` (StrictHostKeyChecking, BatchMode, `--` vor dem Ziel), Werte mit `shq` gequotet.
- Sessions kennen ihren Ordner als `folder` relativ zum Projektordner des Hosts (`localHost.ts` bzw. `hosts.projects_dir`).
- Keine neuen Abhängigkeiten, wenn vermeidbar (kein SFTP-Paket, kein ZIP-Paket).

## Ansätze

- **A: Datei-Blatt mit Listen, Hoch-/Herunterladen, Neuer Ordner (flach, ohne Ändern/Löschen).** Kleiner, risikoärmer.
- **B: voller Datei-Explorer** (zusätzlich Umbenennen, Verschieben, Löschen, Mehrfachauswahl, ZIP). Größer, die App kann dann im
  Projekt Dateien zerstören.
- Gewählt wurde **B** („richtiger Datei-Explorer“). Technik gilt für beide gleich: Dateischicht hinter dem Session-Ziel.

## Entwurf

### Dateischicht (`SessionFiles`, neue Datei `server/src/files.ts`)

Schnittstelle, die `SessionTarget` um `files` erweitert (Wurzel = absoluter Projektordner der Session):

- `list(rel)`: Einträge `{name, type: file|dir|link|other, size, mtime}`, Ordner zuerst, dann nach Name.
- `read(rel)`: Lesestrom einer Datei plus Größe.
- `write(rel, stream, {overwrite})`: schreibt in eine Temp-Datei im Zielordner (`.name.part-ZUFALL`), benennt atomar um; bei
  Abbruch oder Überschreitung des Limits wird die Temp-Datei gelöscht; existiert das Ziel und `overwrite` fehlt → Fehler `exists`.
- `mkdir(rel)`, `rename(from, to)` (auch Verschieben, nie überschreibend), `remove(rel, {recursive})`.
- `archive(rels[])`: ZIP-Strom (siehe unten).

Zwei Umsetzungen: lokal (`node:fs`) und per SSH (feste Befehlsvorlagen, siehe unten).

### Pfadsicherheit (die wichtigste Regel)

- Der Browser sendet nur einen **relativen Pfad** unterhalb des Projektordners, als `/`-getrennte Teile. Server lehnt ab: absolute Pfade,
  `..`, leere Teile, NUL und Zeilenumbrüche, Teile über 255 Zeichen, Pfade über 4096 Zeichen (Prüffunktion `parseRel`, reine Funktion, viele Tests).
- **Lokal:** `realpath` der Wurzel und des (übergeordneten) Ziels, das Ergebnis muss unter der echten Wurzel liegen. Symlinks werden in der
  Liste als `link` angezeigt, aber nie gefolgt, wenn das Ziel außerhalb liegt. Beim Schreiben/Löschen wird `lstat` genutzt (ein Symlink
  wird als Link gelöscht, nie sein Ziel).
- **Fremdhost:** jedes Skript löst Wurzel und Ziel mit `realpath` auf dem Host auf und bricht ab, wenn das Ziel nicht unter der Wurzel
  liegt; der Pfad wird nur als geprüfte, gequotete Zeichenkette eingesetzt (`shq`), nie roh.
- Die Wurzel kommt immer aus der Datenbank (Session → Host + Ordner), nie aus der Anfrage. Die Session muss dem Host gehören; Fremdhost nur,
  wenn erreichbar (sonst 502 wie Start/Stopp).
- Dateinamen aus Uploads: nur der Basisname, dieselben Zeichenregeln wie `parseRel`; `.part-`-Dateien erscheinen nicht in der Liste.

### Schnittstellen (alle hinter Anmeldung, ändernde zusätzlich Origin-Prüfung)

`/api/sessions/:id/files…` (Session-ID wie bei `/api/sessions/:id/terminal`):

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/files?path=REL` | Liste |
| GET | `/files/download?path=REL` | Datei als Download (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, Typ `application/octet-stream`) |
| GET | `/files/archive?path=REL&path=REL…` | ZIP (ein oder mehrere Einträge) |
| PUT | `/files/upload?path=ORDNER&name=NAME[&overwrite=1]` | Roher Body-Stream einer Datei (eine Datei je Anfrage; mehrere Dateien = mehrere Anfragen, parallel höchstens 2) |
| POST | `/files/mkdir` `{path}` | Ordner anlegen |
| POST | `/files/rename` `{from,to}` | Umbenennen/Verschieben, nie überschreibend (409 bei vorhandenem Ziel) |
| POST | `/files/delete` `{paths:[…]}` | Löschen (Ordner rekursiv) |

- Upload als roher Stream statt Multipart: keine neue Abhängigkeit, kein Puffern. Fastify-Parser für `application/octet-stream` als Stream;
  Limit `MAX_UPLOAD_BYTES` (Vorgabe 200 MB, Umgebungsvariable zum Ändern) über `Content-Length` und Zähler im Strom.
- Herunterladen per normaler Browser-Navigation (`<a href download>`): Das Sitzungs-Cookie ist `SameSite=Strict`, GET bleibt ohne Origin-Zwang,
  liefert aber nur dem Angemeldeten. Kein Token in der Adresse.
- Fehler mit `code`: `notFound`, `exists`, `outsideRoot`, `invalidName`, `tooLarge`, `notEmpty` (nicht nötig, da rekursiv), `hostUnreachable` (502), `ioError`.
- Protokoll im Log: nur Aktion, Session, Host, Benutzer, Pfad (relativ), Bytes. Keine Inhalte.
- Gleichzeitige Datenströme je Anwendung begrenzt (z. B. 6), darüber 429. Zeitgrenzen bei Fremdhosts (Leerlauf 30 s ohne Daten bricht ab).

### Fremdhosts per SSH

Jeder Aufruf: `ssh … HOST 'sh -c …'` mit festem Skript, Werte gequotet. Streams über `SshDeps.spawn`.

- `list`: ein Skript, das je Eintrag eine Zeile `TYP<TAB>GRÖSSE<TAB>MTIME<TAB>NAME` ausgibt (`find -maxdepth 1 -printf` mit GNU find; Hosts sind Linux).
  Namen mit Zeilenumbruch oder Tab werden vom Skript übersprungen und im Ergebnis als „übersprungen“ gezählt.
- `read`: `cat -- PFAD` nach Prüfung (`test -f`, `realpath`); Größe vorab per `stat`.
- `write`: `cat > TEMP` von stdin, danach `mv -n` bzw. `mv` bei Überschreiben; bei Abbruch `rm -f TEMP`.
- `mkdir`, `rename` (`mv -n`, danach Prüfung, dass das Ziel nicht schon vorher existierte), `remove` (`rm -rf --` nach `realpath`-Prüfung).
- `archive`: siehe nächster Abschnitt.
- Erreichbarkeit/Host-Schlüssel/Anmeldefehler wie bisher übersetzt (502 `hostUnreachable`).

### ZIP-Download von Ordnern und Mehrfachauswahl

- Ein ZIP-Schreiber im Server (nur „store“, ohne Kompression, Streaming, ZIP64 für große Dateien; CRC-32 aus `node:zlib.crc32`, Node ≥ 22.2).
  Keine Abhängigkeit. Unicode-Namen mit gesetztem UTF-8-Bit.
- Lokal: Dateien rekursiv ablaufen (ohne Symlinks, die hinausführen; Symlinks werden übersprungen), nacheinander einlesen und in den Strom schreiben.
- Fremdhost: ein `tar -cf -` per ssh (nur geprüfte Einträge, `--` vor den Namen), der Server liest den tar-Strom und schreibt daraus den ZIP-Strom
  (ein ssh-Aufruf statt einer je Datei). Es ist der aufwendigste Teil des Plans; Rückfall, falls es nicht tragfähig ist: Download als `.tar.gz`.
- Obergrenze: höchstens 5 000 Dateien und 2 GB je ZIP, danach Abbruch mit klarer Meldung (`tooLarge`).

### Oberfläche (`web/src`)

- `SessionRow.tsx`: neuer Button „Dateien“/„Files“ (nur sichtbar, wenn der Host bereit ist; auf nicht erreichbaren Fremdhosts deaktiviert mit Hinweis).
- `Files.tsx` (Blatt über `Sheet`, wie Palette): Kopfzeile mit Sessionname und Host, Pfadleiste, Werkzeugleiste (Hochladen, Neuer Ordner,
  Aktualisieren; bei Auswahl: Herunterladen als ZIP, Verschieben, Löschen), Liste mit Kontrollkästchen. Eigene Datei `filesApi.ts` (Aufrufe) und
  reine Hilfsfunktionen (Sortierung, Größenformat, Namenskonflikte, Pfadleiste) mit Tests.
- Hochladen mit Fortschrittsbalken je Datei (XHR `upload.onprogress`), Abbrechen, Wiederholen; Namenskonflikt: Dialog „überschreiben / Namen ändern / überspringen“.
- Löschen immer mit Bestätigung, die Namen und (bei Ordnern) „mit allem Inhalt“ nennt. Kein Papierkorb: endgültig.
- Verschieben: Zielordner wählen in einer Ordnerliste ab Projektordner (Zwischenablage-Stil ausgeschlossen, keine Drag-and-drop-Pflicht).
- Handy: Vollbild-Blatt, große Trefferflächen, Aktionen unten; Desktop: Blatt mittig. Status und Fehler immer auch als Text.
- Alle Texte in `en.ts` und `de.ts`, Fehler über `err.<code>`; kein „tmux“ im Text.

## Was dem Bauenden überlassen bleibt

- Konkrete Aufteilung der Dateien und Testaufbau; Reihenfolge der Auslieferung (Vorschlag: 1. lokal Liste/Download/Upload, 2. Ordneroperationen und Löschen,
  3. Fremdhosts, 4. ZIP/Mehrfachauswahl, 5. Oberfläche mit Drag-and-drop).
- Ob `.git`/`node_modules` standardmäßig ausgeblendet werden (Voreinstellung: alles anzeigen).
- Genaue Zeitgrenzen und Obergrenzen, solange sie wie oben begrenzt sind.

## Meine Entscheidungen (zum Gegenlesen)

1. Upload als roher Stream statt Multipart; Limit 200 MB je Datei, einstellbar.
2. ZIP ohne Kompression, ohne Abhängigkeit; auf Fremdhosts über `tar`, mit Rückfall `.tar.gz`.
3. Löschen ist endgültig (mit Bestätigung), kein Papierkorb.
4. Überschreiben nur nach ausdrücklicher Nachfrage; Umbenennen/Verschieben überschreibt nie.
5. Keine Vorschau und kein Bearbeiten im Browser.
6. Download per normalem GET mit Sitzungs-Cookie, kein Token in der Adresse.
7. Symlinks werden angezeigt, aber nie über den Projektordner hinaus verfolgt oder gezippt.
