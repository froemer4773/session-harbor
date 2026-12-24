# Zweisprachige Oberfläche (Englisch und Deutsch)

Stand: 22.12.2026. Entwurf, noch nicht freigegeben.

## Ziel und Grund
Die Oberfläche soll auf Englisch und Deutsch laufen. Voreinstellung ist Englisch. Ist die Browsersprache eine unterstützte Sprache, wird sie angeboten und übernommen. Wer will, wählt die Sprache von Hand. Grund: Die App ist öffentlich (PolyForm Shield) und soll auch ohne Deutschkenntnisse benutzbar sein.

## Nicht-Ziele
- Weitere Sprachen. Das Gerüst soll sie erlauben, geliefert werden nur `en` und `de`.
- Ausgabe der Pi-Skripte (`create-admin`, `login-mode`, …), Server-Logs, README und Doku. Sie bleiben deutsch.
- Sprache pro Konto in der Datenbank (später möglich, dann Migration hinten anhängen).

## Ausgangslage
- `web/src`: 25 Dateien mit deutschem Text, grob 250 bis 350 Texte. Keine i18n-Bibliothek, `index.html` hat `lang="de"`, Datumsformate fest `de-DE` (`Host.tsx`, `Passkeys.tsx`).
- Server: 82 deutsche Fehlertexte (`error: "…"`) in `auth`, `passkeys`, `hosts`, `tmuxSessions`, `backup`, `setup`. `errorText()` in `web/src/api.ts` zeigt sie unverändert an. 19 Server-Tests prüfen deutschen Text.
- Die Sprache muss schon vor der Anmeldung feststehen.

## Ansätze
1. **Eigene kleine Übersetzung, Fehlercodes vom Server (gewählt).** Wörterbücher `de.ts` und `en.ts`, Hook `useT()`, Server liefert `code` und `params`, das Frontend übersetzt. Alle Texte an einer Stelle, keine Sprachlogik im Server, keine neue Abhängigkeit.
2. Bibliothek (react-i18next). Bringt Plural und Interpolation mit, ist für zwei Sprachen aber mehr Gewicht als Nutzen.
3. Server übersetzt nach `Accept-Language`. Verteilt die Texte auf zwei Orte und braucht einen Weg für die Handwahl.

Gewählt: 1 (Empfehlung angenommen am 22.12.2026). Sprache nur im Browser (`localStorage`), nicht im Konto.

## Entwurf
**Gerüst** (`web/src/i18n.ts`, `web/src/locales/en.ts`, `de.ts`)
- `en.ts` ist die Vorlage, `de.ts` ist darauf typgeprüft (fehlender Schlüssel = Typfehler). Werte sind Strings oder kleine Funktionen für Parameter und Plural (`Intl.PluralRules`).
- Auswahl der Sprache in dieser Reihenfolge: gespeicherte Wahl (`localStorage`, Schlüssel `lang`: `en` | `de`), sonst erste unterstützte Sprache aus `navigator.languages` (nur der Hauptteil, `de-AT` → `de`), sonst `en`.
- `LanguageProvider` hält die Sprache, setzt `document.documentElement.lang`, bietet `useT()` und `useLocale()`. Datums- und Zahlenformate nutzen die Sprache statt `de-DE`.
- Die Wahl „Automatisch“ löscht den gespeicherten Wert.

**Sprachwahl**
- Profil: Auswahl Automatisch, English, Deutsch.
- Anmeldeseite (und Einrichtungsseite): kleiner Umschalter, weil dort noch kein Profil erreichbar ist.

**Texte im Frontend**
- Alle sichtbaren Texte inkl. Platzhalter, `title`, `aria-label`, Meldungen im Code und Close-Code-Hinweise in Terminal und Shell wandern in die Wörterbücher.
- Begriffe: „Claude Code Session“ → „Claude Code session“, „Shell“ bleibt, tmux nur in Host-Details und Hinweisen wie bisher. Status steht weiter auch als Text („● running“ / „○ stopped“).
- `<title>` und `lang` in `index.html`: Voreinstellung `en`, das Frontend setzt `lang` beim Start.

**Server-Fehler**
- Antwortform: `{ error: "<englischer Text>", code: "<stabiler_name>", params?: {…} }`. Der englische Text bleibt als Rückfall und für Skripte lesbar.
- `errorText(res)` wird zu einer Funktion, die `code` und `params` über das Wörterbuch übersetzt, sonst `error`, sonst „Error 500“ (übersetzt).
- Codes werden je Datei vergeben (z. B. `auth.badCredentials`, `sessions.nameTaken`). Bestehende Statuscodes und Close-Codes ändern sich nicht.
- Die 19 Tests prüfen `code` statt Text; weitere Antworten bekommen Tests für den `code`.

**Absicherung**
- Test: `de` und `en` haben dieselben Schlüssel und dieselben Parameter.
- Test: Erkennung der Sprache (gespeichert, Browserliste, `de-AT`, unbekannt → `en`).
- Test oder Prüfskript: kein deutscher Text (Umlaute, typische Wörter) in `web/src` außerhalb von `de.ts`.
- Test: jeder Server-Fehlercode hat einen Eintrag in beiden Wörterbüchern.
- Vor dem Abschluss `npm run check`, `npm test`, `npm run build` und Sichtprüfung beider Sprachen am Desktop und in Handybreite (englische Texte sind meist kürzer, Umbrüche trotzdem prüfen).

**Doku**
- `CLAUDE.md` (Regel „Oberfläche … deutsch“) und `CLAUDE.local.md` (Begriffe-Absatz) anpassen: Oberfläche ist zweisprachig, Wörterbücher in `web/src/locales/`. Kommentare, Tests und Doku bleiben deutsch.
- README: ein Satz zur Sprachwahl.

## Umfang
Mittelgroß: ein bis zwei Arbeitsrunden, viel Handarbeit, wenig Risiko. Dateiweise umstellbar; der Server-Teil lässt sich als eigener Schritt ausrollen.

## Dem Bauenden überlassen
Schlüsselnamen, Aufteilung der Wörterbücher (eine Datei je Sprache oder je Bereich), genaue Fehlercodes, englische Formulierungen (Vorschlag liefert Claude, Frank liest gegen).

## Meine Entscheidungen (zum Gegenlesen)
- Eigene Lösung statt Bibliothek.
- `localStorage` statt Konto; Schlüsselname `lang`.
- Englischer Text bleibt im Server-Feld `error` als Rückfall.
- Pi-Skripte, Logs, README und Doku bleiben deutsch.
