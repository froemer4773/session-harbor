# Sicherheit

**Deutsch** · [English](SECURITY.en.md)

## Was die App ist

SessionHarbor gibt über den Browser Zugriff auf eine **Shell** und auf **Claude Code** auf deinen Rechnern, bei weiteren Hosts über SSH. Wer die Anmeldung überwindet, hat damit praktisch die Rechte des App-Benutzers auf allen eingerichteten Hosts. Betreibe die App entsprechend vorsichtig.

## Empfehlungen für den Betrieb

- **Nur hinter HTTPS** betreiben (Reverse Proxy mit Zertifikat, WebSockets weiterleiten). Den App-Port nicht ins Internet öffnen, nur den Proxy. Ausnahme ist `INSECURE_HTTP=1` (siehe README): Betrieb ohne HTTPS nur in einem vertrauten Heimnetz, mit dem Wissen, dass Passwort und Sitzung dort unverschlüsselt übertragen werden und Passkeys nicht gehen.
- **Nach der Einrichtung auf „nur Passkey“ umstellen** (`npm run login-mode -w server -- passkey`) und mindestens zwei Passkeys auf zwei Geräten anlegen. Dann gibt es von außen kein Passwort mehr zum Durchprobieren. Details und Notfallwege stehen in der README.
- Die App **nie als root** starten, sie braucht keine Root-Rechte. Dem App-Benutzer nur das erlauben, was er für seine Arbeit braucht.
- `ALLOWED_ORIGIN` auf die öffentliche Adresse setzen.
- Das Schlüsselpaar der App (`data/ssh/`) und die Datenbank (`data/tmux-manager.db`) schützen: Sie enthalten Zugangsdaten und Host-Schlüssel. Nicht ins Repository, nicht in geteilte Ablagen, keine Sicherung ohne Verschlüsselung.
- Auf Fremdhosts den App-Schlüssel nur für einen Benutzer mit begrenzten Rechten eintragen und beim Entfernen eines Hosts aus `authorized_keys` löschen.
- Zusätzliche Absicherung (VPN, IP-Einschränkung am Proxy, Zugriffsschutz des Proxys) ist ausdrücklich sinnvoll.

## Eingebaute Schutzmaßnahmen

Alle Schnittstellen außer `/api/health`, `/api/auth/login` und `/api/auth/config` verlangen eine Sitzung. Zustandsändernde Anfragen und der WebSocket-Aufbau prüfen den Origin. Sitzungen liegen nur als Hash in der Datenbank, Passwörter mit scrypt. Sperre nach 5 Fehlversuchen. Die Host-Shell verlangt eine erneute Bestätigung (5 Minuten gültig). SSH nutzt nur den App-Schlüssel, bestätigte Host-Schlüssel (`StrictHostKeyChecking=yes`) und nie eine Shell-Zwischenschicht für Befehle der App. tmux und Claude werden ohne Shell gestartet, Eingaben werden streng geprüft. Im Log stehen nie Eingaben des Terminals. Technische Einzelheiten: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).

## Ersteinrichtung

Solange es noch keinen Benutzer gibt, verlangt die Einrichtung im Browser einen **Einrichtungscode**, den nur die Person sieht, die Zugriff auf den Rechner hat (Ausgabe des Setup-Skripts oder Datei `data/setup-code`). Wer die Adresse der frisch installierten App findet, kann sich dadurch nicht selbst zum Admin machen. Gib den Code nicht weiter und schließe die Einrichtung zügig ab; danach ist der Weg abgeschaltet.

## Bewusste Abwägungen

- **Terminal einer Claude Code Session:** Es verlangt keine erneute Bestätigung, anders als die Host-Shell. Darin lassen sich aber Befehle ausführen (und Claude Code selbst führt Befehle aus). Wer eine angemeldete Sitzung übernimmt, hat damit praktisch Shell-Rechte. Schutz: Passkey-Pflicht, HTTPS, kurze Sitzungen, Abmelden beendet offene Terminals.
- **Passkeys verwalten:** Im Modus „Passwort“ ist dafür keine frische Bestätigung nötig, im Modus „nur Passkey“ schon. Wer ohnehin nur Passkeys nutzt, ist damit besser geschützt.
- **Hosts anlegen und ändern** (Adresse, Benutzer, Claude-Pfad) verlangt eine frische Bestätigung per Passkey, weil sich darüber Befehle auf den Hosts steuern lassen.
- **Sperre:** 5 Fehlversuche je Adresse und Benutzer sowie 20 je Benutzername insgesamt, jeweils 15 Minuten. Das schützt gegen Durchprobieren, kann aber auch den Passwort-Login eines Benutzers vorübergehend blockieren. Der Passkey-Login bleibt davon unberührt.
- **Datei-Explorer:** Er arbeitet nur im Projektordner einer Session. Der Browser schickt nur Pfade relativ dazu, die Wurzel kommt immer aus der Datenbank, jedes Pfadteil wird geprüft und aufgelöst (kein `..`, keine Symlinks aus dem Ordner heraus), nichts wird stillschweigend überschrieben. Wer angemeldet ist, kann dort aber Dateien des Projekts lesen, ersetzen und löschen, ähnlich wie im Terminal. Auf Fremdhosts läuft das über SSH mit festen Skripten.
- **Palette:** Die Texte der Palette liegen unverschlüsselt in der Datenbank. Keine Schlüssel oder Passwörter dort speichern.
- **Client-Adresse:** Hinter einem Reverse Proxy vertraut die App `X-Forwarded-For` nur von Adressen im lokalen Netz (`TRUSTED_PROXIES`). Den App-Port nicht ins Internet öffnen.

## Was geprüft wurde, und was das nicht heißt

Stand Dezember 2026, alles mit Werkzeugen (KI-gestützt), kein Penetrationstest durch Fachleute:

- **Security-Audit-Skill von Cloudflare, drei Läufe.** Lauf 1 (Gesamtüberblick, Commit `b77c305`): kein Befund ab „mittel“. Lauf 2: die Dateischicht für Fremdhosts (alle Shell-Skripte, Tar-Leser, ZIP) und die Git-Historie auf Zugangsdaten und persönliche Angaben, keine Schwachstelle. Lauf 3 (Voll-Lauf, zehn Prüfer je Teilsystem, vier Gegenprüfer): fünf Befunde, keiner ab „hoch“, einer „mittel“ (Fremdhost-Ordnerliste ohne Grenze), zwei „niedrig“ (Anmelde-Last ohne Konto, Passkey-Herausforderungen), zwei „informativ“. Alle in Version 1.1.120 behoben. Nach den Korrekturen wurde der Lauf nicht wiederholt.
- **Strix, externer Test gegen die laufende Instanz (Version 1.1.111).** Gesamtrisiko niedrig, keine ausnutzbare Schwachstelle. Hinweis auf fehlende Sicherheits-Kopfzeilen und eine Begrenzung für `POST /api/auth/passkey/login/options`: beides seit 1.1.126 umgesetzt. Nicht getestet wurden die Schreibwege hinter der erneuten Bestätigung.
- **Claude Code Security Review über die ganze App** (nicht nur über einen Diff): kein Befund mit hoher Sicherheit. Gelesen wurden Server, Anmeldung, Passkeys, SSH, Datei-Explorer, Skripte und die Muster im Frontend; `remoteFiles.ts` nur bis Zeile 600 und `zip.ts` nicht (beide sind durch Lauf 2 geprüft). Zwei Hinweise unterhalb der Meldeschwelle stehen schon oben unter „Bewusste Abwägungen“: Passkeys verwalten im Modus „Passwort“ ohne frische Bestätigung, und das Terminal einer Claude Code Session (und der Datei-Explorer) ohne erneute Bestätigung.
- **Abhängigkeiten:** `npm audit --omit=dev` meldet 0 Schwachstellen.

**Nicht geprüft** wurden das Verhalten hinter einem echten Reverse Proxy und CDN (außer dem Strix-Test), echte Passkey-Geräte, die Sicherheit der Fremdhosts selbst und alles, was nur durch menschliche Penetrationstester auffällt. Solche Prüfungen sind kein Beweis für Fehlerfreiheit.

## Eine Sicherheitslücke melden## Eine Sicherheitslücke melden

Bitte **nicht** als öffentliches Issue. Nutze „Report a vulnerability“ unter dem Reiter *Security* des GitHub-Repositorys (private Meldung). Beschreibe, was du gefunden hast, wie man es nachstellt und welche Version betroffen ist. Eine Antwort kann einige Tage dauern; es gibt keine Zusage zu Fristen oder Belohnungen.

## Haftung

Die Software wird, wie in der [Lizenz](LICENSE) beschrieben, ohne Gewährleistung bereitgestellt.
