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
- **Docker:** Wer die App Docker nutzen lässt (Benutzer in der Gruppe `docker`), gibt ihr damit Root-Rechte auf diesem Host: Ein Container kann das ganze Dateisystem des Hosts einbinden. Vorlagen ändern, einen Container starten und entfernen verlangen deshalb eine frische Bestätigung; gefährliche Zusatzoptionen werden vor dem Start gewarnt. Einmal-Passwörter erscheinen nur einmal und werden nicht gespeichert. Die Vorlage „Pi OS (systemd)“ ist bewusst privilegiert und lauscht auf allen Schnittstellen des Hosts; nutze sie nur in einem vertrauten Netz.
- **Palette:** Die Texte der Palette liegen unverschlüsselt in der Datenbank. Keine Schlüssel oder Passwörter dort speichern.
- **Client-Adresse:** Hinter einem Reverse Proxy vertraut die App `X-Forwarded-For` nur von Adressen im lokalen Netz (`TRUSTED_PROXIES`). Den App-Port nicht ins Internet öffnen.

## Sicherheitsprüfungen

Die App wurde mehrfach geprüft (Security-Audit-Skill, externer Test von außen, Claude Code Security Review), zuletzt im Dezember 2026. Dabei wurde keine ausnutzbare Schwachstelle gefunden; kleinere Hinweise wurden behoben. Das sind automatisierte Prüfungen, kein Test durch Fachleute, und sie sind kein Beweis für Fehlerfreiheit. Die bewussten Abwägungen stehen oben.

## Eine Sicherheitslücke melden## Eine Sicherheitslücke melden

Bitte **nicht** als öffentliches Issue. Nutze „Report a vulnerability“ unter dem Reiter *Security* des GitHub-Repositorys (private Meldung). Beschreibe, was du gefunden hast, wie man es nachstellt und welche Version betroffen ist. Eine Antwort kann einige Tage dauern; es gibt keine Zusage zu Fristen oder Belohnungen.

## Haftung

Die Software wird, wie in der [Lizenz](LICENSE) beschrieben, ohne Gewährleistung bereitgestellt.
