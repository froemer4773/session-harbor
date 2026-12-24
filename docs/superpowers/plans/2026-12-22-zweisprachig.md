# Zweisprachige Oberfläche (en/de) Umsetzungsplan

> **Für Ausführende:** Pflicht-Skill: `superpowers:subagent-driven-development` (empfohlen) oder `superpowers:executing-plans`. Schritte mit Kästchen (`- [ ]`) abhaken.

**Ziel:** Die Oberfläche läuft auf Englisch und Deutsch, Voreinstellung Englisch, Browsersprache wird übernommen, Handwahl im Profil und auf der Anmeldeseite.

**Aufbau:** Kleine eigene Übersetzung im Frontend (`web/src/i18n.ts`, Wörterbücher `web/src/locales/en.ts` und `de.ts`), Sprache in `localStorage` (`lang`). Der Server schickt Fehler als `{ error: <englisch>, code, params? }`, das Frontend übersetzt den `code`. Umstellung dateiweise, abgesichert durch Tests (gleiche Schlüssel, vollständige Fehlercodes, kein deutscher Text in umgestellten Dateien).

**Technik:** React 18, Vite 7, TypeScript, Fastify 5, Vitest 5 (neu auch im Paket `web`, nur als Dev-Abhängigkeit, ohne jsdom).

**Entwurf:** `docs/superpowers/specs/2026-12-22-zweisprachig-design.md`

## Globale Vorgaben
- Sprachen: `en` und `de`. Voreinstellung `en`. `localStorage`-Schlüssel `lang`, Werte `en` | `de`; „Automatisch“ = Schlüssel gelöscht.
- Auswahl: gespeicherte Wahl, sonst erste unterstützte Sprache aus `navigator.languages` (nur Hauptteil, `de-AT` → `de`), sonst `en`.
- Server-Fehlerform: `{ error: "<englischer Text>", code: "<bereich.name>", params?: {…} }`. Statuscodes und WebSocket-Close-Codes bleiben unverändert.
- Keine neue Laufzeit-Abhängigkeit. Datum und Zahlen über `Intl` mit der gewählten Sprache, nie fest `de-DE`.
- Begriffe: „Claude Code session“ (englisch), „Shell“ bleibt. Status steht auch als Text.
- Bleiben deutsch: Pi-Skripte, Server-Logs, README, Doku, Kommentare, Tests.
- Keine echten Hostnamen/Adressen in Tests (`192.0.2.0/24`, `example.com`). Keine Datenbank-Migration nötig.
- Commits nur lokal auf dem Zweig `i18n` (die Prüfung je Task braucht sie), nie pushen. Commit-Nachricht endet mit den Zeilen `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` und `Claude-Session: https://claude.ai/code/session_01YFVdwu2yFzuE7amoDV8wu1`.
- Vor jedem Abschluss eines Task: `npm run check`; am Ende zusätzlich `npm test` und `npm run build`.

## Review-Fokus
1. Ungültige oder kaputte gespeicherte Sprache (`"fr"`, leerer String) → Automatisch, nie ein Absturz.
2. Browsersprachen `de-AT`, `DE`, `de_DE`, `["fr-FR","de"]`, `[]` → `de`, `de`, `de`, `de`, `en`.
3. `localStorage` nicht lesbar oder nicht schreibbar (privater Modus wirft) → App startet, Wahl gilt nur bis zum Neuladen.
4. Fehlerantwort mit unbekanntem `code`, ohne JSON (Proxy-502 als HTML) oder ohne Netz → englischer `error`-Text oder „Error 502“ übersetzt, nie ein Schlüsselname oder leerer Text.
5. Platzhalter ohne Wert (`{count}` fehlt) → bleibt sichtbar stehen, nie „undefined“. Sprachwechsel bei offenem Terminal darf die Verbindung nicht trennen.

---

### Task 1: Übersetzungskern und Web-Tests

**Dateien:**
- Erstellen: `web/src/i18n.ts`, `web/src/locales/en.ts`, `web/src/locales/de.ts`, `web/src/i18n.test.ts`, `web/src/locales.test.ts`
- Ändern: `web/package.json` (Skript `test`: `vitest run`, Dev-Abhängigkeit `vitest` in der Version des Servers), `package.json` (Wurzel-`test`: `npm run test -w server && npm run test -w web`)

**Schnittstellen:**
- Erzeugt (`i18n.ts`):
  - `type Lang = "en" | "de"`, `type Choice = Lang | "auto"`, `type Params = Record<string, string | number>`
  - `type Key = keyof typeof en` (flache Schlüssel wie `"login.title"`; Fehlertexte unter `"err.<code>"`)
  - `detectLanguage(saved: string | null, browser: readonly string[]): Lang`
  - `readChoice(storage: Pick<Storage, "getItem"> | undefined): Choice`, `writeChoice(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, choice: Choice): void` (verschluckt Ausnahmen)
  - `interpolate(template: string, params?: Params): string` (ersetzt `{name}`, fehlender Wert lässt `{name}` stehen)
  - `translate(lang: Lang, key: Key, params?: Params): string`
  - Modulzustand mit `getLang(): Lang`, `getChoice(): Choice`, `setChoice(c: Choice): void`, `subscribe(fn: () => void): () => void`, `t(key: Key, params?: Params): string` (für Code außerhalb von Komponenten), `intlLocale(): string` (= aktuelle Sprache)
- `en.ts` exportiert `en` (Vorlage, `as const`-frei, Werte `string`); `de.ts` exportiert `de: Record<Key, string>` (fehlender Schlüssel = Typfehler).

- [ ] **Schritt 1: Tests schreiben (`i18n.test.ts`)**: `detectLanguage` mit den Fällen aus Review-Fokus 1 und 2 (zusätzlich `saved: "de"` schlägt Browser `["en"]`, `saved: "en"` schlägt Browser `["de"]`); `readChoice`/`writeChoice` mit Attrappe, die wirft (Fokus 3) und mit Attrappe, die `"fr"` liefert (→ `"auto"`); `interpolate("a {n} b {x}", {n: 2})` = `"a 2 b {x}"` (Fokus 5); `translate("de", …)` und `translate("en", …)` für einen Probeschlüssel.
- [ ] **Schritt 2: Test `locales.test.ts`**: `Object.keys(de)` und `Object.keys(en)` sind gleich; je Schlüssel dieselbe Menge an `{platzhaltern}` in beiden Sprachen.
- [ ] **Schritt 3: Tests laufen lassen, Fehlschlag prüfen:** `npm run test -w web`, erwartet FAIL (Module fehlen).
- [ ] **Schritt 4: `i18n.ts` und die zwei Wörterbücher mit einem Probeschlüssel anlegen**, `web/package.json` und Wurzel-`package.json` anpassen, `npm install` für die Dev-Abhängigkeit.
- [ ] **Schritt 5:** `npm run test -w web` PASS, `npm run check` ohne Fehler.
- [ ] **Schritt 6:** Commit-Vorschlag `i18n: Übersetzungskern und Web-Tests`.

### Task 2: Provider, Sprachwahl, Anmelde- und Profilseite

**Dateien:**
- Erstellen: `web/src/LanguageContext.tsx`, `web/src/LanguageSwitch.tsx`
- Ändern: `web/src/main.tsx`, `web/src/Login.tsx`, `web/src/Setup.tsx`, `web/src/Profile.tsx`, `web/index.html` (`lang="en"`), `web/src/locales/*.ts`

**Schnittstellen:**
- Verbraucht: `getLang`, `getChoice`, `setChoice`, `subscribe`, `translate` aus Task 1.
- Erzeugt: `LanguageProvider({children})` (hält die Sprache über `subscribe`, setzt `document.documentElement.lang`, Kinder werden **nicht** neu eingehängt), `useT(): (key: Key, params?: Params) => string`, `useLanguage(): { lang: Lang; choice: Choice; setChoice(c: Choice): void }`, `<LanguageSwitch />` (Auswahlfeld mit „Automatic“/„Automatisch“, „English“, „Deutsch“; die Sprachnamen selbst werden nie übersetzt).

- [ ] **Schritt 1:** `LanguageContext.tsx` mit Provider und Hooks; `setChoice` im Modul schreibt über `writeChoice(window.localStorage, …)`; Startwert aus `readChoice` und `navigator.languages`. Den Provider in `main.tsx` um `<App />` legen.
- [ ] **Schritt 2:** `LanguageSwitch.tsx` anlegen, in `Profile.tsx` als eigene Karte „Language“ und klein oben rechts in `Login.tsx` und `Setup.tsx` einbauen.
- [ ] **Schritt 3:** Alle Texte von `Login.tsx`, `Setup.tsx`, `Profile.tsx`, `main.tsx` (`lade …`) und der neuen Komponenten in die Wörterbücher legen (`login.*`, `setup.*`, `profile.*`, `lang.*`, `boot.loading`), Komponenten auf `useT()` umstellen.
- [ ] **Schritt 4:** Prüfen im Browser (Demo-Server, siehe Task 13): Sprache wechseln auf der Anmeldeseite ohne Neuladen, Wahl bleibt nach Neuladen, „Automatisch“ folgt der Browsersprache.
- [ ] **Schritt 5:** `npm run check` und `npm run test -w web` PASS. Commit-Vorschlag `i18n: Provider und Sprachwahl`.

### Task 3: Fehlerübersetzung (Server-Hilfe und Frontend)

**Dateien:**
- Erstellen: `server/src/errors.ts`, `server/src/errors.test.ts`, `web/src/errors.ts`, `web/src/errors.test.ts`
- Ändern: `web/src/api.ts`, `web/src/HostShell.tsx`, `web/src/PasswordForm.tsx`, `web/src/ProfileName.tsx` (statt `text === "unauthorized"` auf den Code prüfen), `web/src/locales/*.ts` (`err.unknown`: „Error {status}“ / „Fehler {status}“), `web/src/locales.test.ts`

**Schnittstellen:**
- Erzeugt (Server): `sendError(reply: FastifyReply, status: number, code: string, message: string, params?: Record<string, string | number>): FastifyReply` sendet `{ error: message, code, params }` (ohne `params`, wenn leer).
- Erzeugt (Web): `describeError(status: number, body: { error?: string; code?: string; params?: Params } | undefined): { code: string | undefined; text: string }` (bekannter Code → `t("err." + code, params)`, sonst `body.error`, sonst `t("err.unknown", {status})`); `readError(res: Response): Promise<{ code: string | undefined; text: string }>` (fängt kaputtes JSON ab); `errorText(res)` bleibt als Kurzform für `(await readError(res)).text`.

- [ ] **Schritt 1: Tests:** `errors.test.ts` (Server) prüft Statuscode und Körper von `sendError` an einer Wegwerf-Fastify-Route; `errors.test.ts` (Web) prüft die vier Fälle aus Review-Fokus 4 plus „bekannter Code mit Parametern“ in beiden Sprachen (Probe-Schlüssel im Wörterbuch).
- [ ] **Schritt 2:** `locales.test.ts` um den Test ergänzen: Jedes `sendError(<reply>, <status>, "<code>"`-Literal in `server/src/*.ts` (ohne Tests, per Regex gelesen) hat `err.<code>` in `en` und `de`. Er besteht vorerst, weil noch niemand `sendError` nutzt.
- [ ] **Schritt 3:** `npm run test -w server -- errors` und `npm run test -w web` laufen lassen (FAIL), dann `errors.ts` (beide) und `api.ts` umsetzen. Die drei Vergleiche auf `code === "unauthorized"` umstellen.
- [ ] **Schritt 4:** Beide Testläufe PASS, `npm run check`. Commit-Vorschlag `i18n: Fehlercodes vom Server, Übersetzung im Frontend`.

## Regeln für Task 4 bis 8 (Server-Fehler auf Codes umstellen)

Code `bereich.name` in camelCase (z. B. `auth.badCredentials`, `sessions.nameTaken`), englischer Text im Argument `message`, Wörterbuchschlüssel `err.<code>` in `en.ts` und `de.ts` (der deutsche Text ist der bisherige Servertext). Variable Teile (Namen, Zahlen) wandern in `params` und `{platzhalter}`. Die bisherigen Sonderwerte `unauthorized`, `reauth`, `origin`, `bad request`, `Not Found` bekommen die Codes `common.unauthorized`, `common.reauth`, `common.origin`, `common.badRequest`, `common.notFound`, `common.tooManyAttempts` (in Task 4 angelegt, danach von allen genutzt). Jede Aufgabe: Tests, die Text aus `error` prüfen (`grep -nE "error.*(toBe|toContain|toMatch|toEqual)" server/src/<datei>.test.ts`), prüfen stattdessen `code` (und `params`, wo sinnvoll); dazu ein Test je neuem Code, der nicht schon einen hat.

## Regeln für Task 9 bis 12 (Frontend-Texte in die Wörterbücher)

Vor der ersten dieser Aufgaben (Task 9) `web/src/germanText.test.ts` anlegen: Hilfsfunktion `findGermanText(source: string): string[]` (entfernt `//`- und `/* */`-Kommentare, sucht in Zeichenketten und JSX-Text nach `ä ö ü ß` und einer kurzen Wortliste: Abbrechen, Speichern, Löschen, Anmelden, Passwort, Fehler, Sitzung, Hinweis, nicht, wird). Der Test prüft die Hilfsfunktion an zwei Beispielstrings und dann, dass `findGermanText` für jede Datei der Liste `MIGRIERT` leer ist. Jede Aufgabe hängt ihre Dateien an `MIGRIERT` an (erst Test rot, dann umstellen). Komponenten nutzen `useT()`, Code außerhalb von Komponenten (`api.ts`, `authConfig.ts`-Funktionen, `router.ts`) nutzt `t` aus `i18n.ts`; Platzhalter, `title`, `aria-label` und Meldungen im Code zählen mit; Datumsfunktionen (`dateOnly` in `Host.tsx`, `fmt` in `Passkeys.tsx`) nehmen `intlLocale()`; Pluralfälle mit zwei Schlüsseln (`….one`, `….other`) und `count === 1`. Schlüssel nach Datei benannt (`passkeys.*`, `hostShell.*`). Englisch formuliert der Ausführende, Frank liest gegen.

### Task 4: auth.ts und setup.ts

**Dateien:** `server/src/auth.ts` (15), `server/src/setup.ts` (4), `app.test.ts`, `setup.test.ts`, `hosts.test.ts:160`, `web/src/locales/*.ts`

Gemeinsame `common.*`-Codes anlegen. Der Fehlerbehandler bei `auth.ts:127` (`bad request`) ebenfalls. Bei `setup.ts:107` (`(err as Error).message`) die Prüfregel mit eigenem Code und `params` abbilden. Prüfen, ob Fastify-Schemafehler (400) das Frontend mit `error: "Bad Request"` erreichen, und dann einen allgemeinen Code liefern.

- [ ] **Schritt 1: Tests auf `code` umschreiben**, `npm run test -w server -- <datei>` zeigt FAIL.
- [ ] **Schritt 2: `reply.code(N).send({ error: … })` durch `sendError(reply, N, code, englisch, params?)` ersetzen**, Wörterbücher füllen (siehe „Regeln für Task 4 bis 8“).
- [ ] **Schritt 3:** `npm run test -w server`, `npm run test -w web` (prüft Vollständigkeit der Codes) und `npm run check` PASS. Commit-Vorschlag `i18n: auth.ts und setup.ts`.

### Task 5: passkeys.ts

**Dateien:** `server/src/passkeys.ts` (16), `passkeys.test.ts:415`, `web/src/locales/*.ts`

`describeWebAuthnError` im Frontend bleibt für Task 9.

- [ ] **Schritt 1: Tests auf `code` umschreiben**, `npm run test -w server -- <datei>` zeigt FAIL.
- [ ] **Schritt 2: `reply.code(N).send({ error: … })` durch `sendError(reply, N, code, englisch, params?)` ersetzen**, Wörterbücher füllen (siehe „Regeln für Task 4 bis 8“).
- [ ] **Schritt 3:** `npm run test -w server`, `npm run test -w web` (prüft Vollständigkeit der Codes) und `npm run check` PASS. Commit-Vorschlag `i18n: passkeys.ts`.

### Task 6: tmuxSessions.ts und backup.ts

**Dateien:** `server/src/tmuxSessions.ts` (10, **ohne** Zeile 299), `server/src/backup.ts` (3), zugehörige Tests, `web/src/locales/*.ts`

Bei `backup.ts` auch `skipped[].reason` um `code` ergänzen (`{name, reason, code}`), `Backup.tsx` zeigt den übersetzten Grund (Frontend-Teil in Task 10). Zeile 299 (`remote.requirements`) folgt in Task 7.

- [ ] **Schritt 1: Tests auf `code` umschreiben**, `npm run test -w server -- <datei>` zeigt FAIL.
- [ ] **Schritt 2: `reply.code(N).send({ error: … })` durch `sendError(reply, N, code, englisch, params?)` ersetzen**, Wörterbücher füllen (siehe „Regeln für Task 4 bis 8“).
- [ ] **Schritt 3:** `npm run test -w server`, `npm run test -w web` (prüft Vollständigkeit der Codes) und `npm run check` PASS. Commit-Vorschlag `i18n: tmuxSessions.ts und backup.ts`.

### Task 7: hosts.ts

**Dateien:** `server/src/hosts.ts` (34 Fehler, plus Zeile 235 und `requirements`), `server/src/tmuxSessions.ts:299`, `hosts.test.ts`, `web/src/locales/*.ts`

`requirements(hostNum)` liefert statt eines Strings `{ code: string; message: string; params?: … } | undefined`; die Stelle in `tmuxSessions.ts:299` nutzt es. Die Texte mit „1 Claude Code Session“ und „SSH-Benutzer“ werden Codes mit `count`.

- [ ] **Schritt 1: Tests auf `code` umschreiben**, `npm run test -w server -- <datei>` zeigt FAIL.
- [ ] **Schritt 2: `reply.code(N).send({ error: … })` durch `sendError(reply, N, code, englisch, params?)` ersetzen**, Wörterbücher füllen (siehe „Regeln für Task 4 bis 8“).
- [ ] **Schritt 3:** `npm run test -w server`, `npm run test -w web` (prüft Vollständigkeit der Codes) und `npm run check` PASS. Commit-Vorschlag `i18n: hosts.ts`.

### Task 8: hint-Texte der Host-Prüfung

**Dateien:** `server/src/hosts.ts` (`hint` bei Zeilen 82, 85, 166), `server/src/host.ts` (`hint` bei 124 und 128), `web/src/Host.tsx`, `web/src/HostStatus.tsx`, `host.test.ts`, `hosts.test.ts`, `web/src/locales/*.ts`

`hint` bleibt englischer Text, dazu neu `hintCode` (`host.hint.<name>`); das Frontend zeigt `t("host.hint.<name>")` und fällt auf `hint` zurück. Die Werte von `state` (`angemeldet` usw.) bleiben unverändert, sie sind Schnittstellenwerte; nur ihre Anzeige wird übersetzt (Task 11). Der Schritt-Text „Wörterbücher füllen“ gilt hier für die Schlüssel `host.hint.*`; der Vollständigkeitstest für `err.*` bleibt unberührt.

- [ ] **Schritt 1: Tests auf `code` umschreiben**, `npm run test -w server -- <datei>` zeigt FAIL.
- [ ] **Schritt 2: `reply.code(N).send({ error: … })` durch `sendError(reply, N, code, englisch, params?)` ersetzen**, Wörterbücher füllen (siehe „Regeln für Task 4 bis 8“).
- [ ] **Schritt 3:** `npm run test -w server`, `npm run test -w web` (prüft Vollständigkeit der Codes) und `npm run check` PASS. Commit-Vorschlag `i18n: hint-Texte der Host-Prüfung`.

### Task 9: Anmeldung und Konto

**Dateien:** `Login.tsx` und `Setup.tsx` (soweit nicht in Task 2 erledigt), `Passkeys.tsx` (inkl. `describeWebAuthnError`), `PasswordForm.tsx`, `ProfileName.tsx`, `authConfig.ts`, `web/src/germanText.test.ts` (neu, siehe Regeln)



- [ ] **Schritt 1:** Dateien an `MIGRIERT` in `web/src/germanText.test.ts` anhängen, `npm run test -w web` zeigt FAIL.
- [ ] **Schritt 2:** Texte umstellen, beide Wörterbücher ergänzen (siehe „Regeln für Task 9 bis 12“), `npm run test -w web` PASS (Parität und Wortprüfung), `npm run check`.
- [ ] **Schritt 3:** Commit-Vorschlag `i18n: Anmeldung und Konto`.

### Task 10: Navigation und Sessions

**Dateien:** `Shell.tsx`, `router.ts`, `HostsScreen.tsx`, `HostScreen.tsx`, `useHosts.tsx`, `useSessions.tsx`, `SessionRow.tsx`, `NewSessionForm.tsx`, `Settings.tsx`, `Backup.tsx` (inkl. `skipped[].code`)



- [ ] **Schritt 1:** Dateien an `MIGRIERT` in `web/src/germanText.test.ts` anhängen, `npm run test -w web` zeigt FAIL.
- [ ] **Schritt 2:** Texte umstellen, beide Wörterbücher ergänzen (siehe „Regeln für Task 9 bis 12“), `npm run test -w web` PASS (Parität und Wortprüfung), `npm run check`.
- [ ] **Schritt 3:** Commit-Vorschlag `i18n: Navigation und Sessions`.

### Task 11: Hosts

**Dateien:** `Host.tsx`, `HostStatus.tsx` (Anzeige von `state` und `connection`), `AddHost.tsx`, `EditHost.tsx`, `SshKeyHint.tsx`, `HostSessions.tsx`, `HostShell.tsx`



- [ ] **Schritt 1:** Dateien an `MIGRIERT` in `web/src/germanText.test.ts` anhängen, `npm run test -w web` zeigt FAIL.
- [ ] **Schritt 2:** Texte umstellen, beide Wörterbücher ergänzen (siehe „Regeln für Task 9 bis 12“), `npm run test -w web` PASS (Parität und Wortprüfung), `npm run check`.
- [ ] **Schritt 3:** Commit-Vorschlag `i18n: Hosts`.

### Task 12: Terminal

**Dateien:** `TerminalCore.tsx`, `TerminalView.tsx` (`STATUS_TEXT`, Hinweise zu den Close-Codes 4400 bis 4429), `TerminalScreen.tsx`



- [ ] **Schritt 1:** Dateien an `MIGRIERT` in `web/src/germanText.test.ts` anhängen, `npm run test -w web` zeigt FAIL.
- [ ] **Schritt 2:** Texte umstellen, beide Wörterbücher ergänzen (siehe „Regeln für Task 9 bis 12“), `npm run test -w web` PASS (Parität und Wortprüfung), `npm run check`.
- [ ] **Schritt 3:** Commit-Vorschlag `i18n: Terminal`.

### Task 13: Abschluss, Doku, Gesamtprüfung

**Dateien:** `web/src/germanText.test.ts` (Liste `MIGRIERT` durch alle `web/src/*.ts(x)` außer `locales/` und Tests ersetzen), `CLAUDE.md`, `CLAUDE.local.md`, `README.md`, `docs/ARCHITEKTUR.md`

- [ ] **Schritt 1:** Der Test scannt jetzt alle Dateien; Treffer beheben (verbliebene deutsche Texte, Rest in Kommentaren zulässig).
- [ ] **Schritt 2:** `CLAUDE.md`: Regel „Oberfläche … deutsch“ ändern in „Oberfläche zweisprachig (en/de, Wörterbücher in `web/src/locales/`), Kommentare, Tests und Doku deutsch“, `CLAUDE.local.md`: Absatz „Begriffe in der Oberfläche“ um die englischen Begriffe und den Hinweis auf `err.*`/`code` ergänzen, `README.md`: ein Satz zur Sprachwahl, `docs/ARCHITEKTUR.md`: Abschnitt „Sprachen“ (Auswahl, `localStorage`, Fehlercodes).
- [ ] **Schritt 3:** `npm run check`, `npm test`, `npm run build`: alles PASS.
- [ ] **Schritt 4:** Sichtprüfung im Browser mit dem Demo-Server (ohne tmux nötig, siehe Notizen „Werkzeug-Eigenheiten“): beide Sprachen auf Desktop und in Handybreite (Umbrüche der Tab-Leiste, Formulare), Sprachwechsel bei offenem Terminal, Fehlerfälle (falsches Passwort, doppelter Name) in beiden Sprachen.
- [ ] **Schritt 5:** Commit-Vorschlag `i18n: Doku und Gesamtprüfung`. Deploy ist ein eigener Schritt nach Franks OK.

## Selbstprüfung
- Abdeckung des Entwurfs: Gerüst (1), Sprachwahl (2), Fehlerform (3), Serverfehler (4 bis 8), Frontendtexte inkl. Datum und Begriffe (9 bis 12), Absicherungstests (1, 3, 9 bis 13), Doku (13).
- Neu gegenüber dem Entwurf: `hint`, `skipped[].reason` und `requirements()` laufen ebenfalls über Codes, weil sie im Frontend angezeigt werden; `state`-Werte bleiben Schnittstelle.
