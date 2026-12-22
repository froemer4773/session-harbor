# SessionHarbor

Web-App, die Claude Code Sessions (`claude --remote-control`, laufen in tmux) im Browser verwaltet und bedienbar macht, am Desktop und am Handy. Installation und Bedienung: [README.md](README.md). Aufbau und Entscheidungen: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md). Lizenz: PolyForm Shield 1.0.0 ([LICENSE](LICENSE)).

## Regeln für die Arbeit am Code

- Sprache: Die Oberfläche ist zweisprachig (Englisch als Voreinstellung, Deutsch; Wörterbücher in `web/src/locales/`, neue Texte immer in beiden Sprachen, Serverfehler mit `code` über `sendError`). Kommentare, Tests und Doku sind deutsch.
- Erst planen, dann coden. Keine Pushes, PRs oder Änderungen außerhalb des Repo-Ordners ohne ausdrückliche Zustimmung.
- Nichts erfinden, bei Unklarheiten nachfragen.
- Was von tmux, `node-pty` oder `ssh` abhängt, steht hinter Schnittstellen (`TmuxDriver`, `SpawnPty`, `SshDeps`) und wird in Tests mit Attrappen ersetzt. Vitest startet nie echtes tmux oder ssh.
- Datenbank-Migrationen in `server/src/db.ts` nur hinten anhängen.
- Zugangsdaten, Hostnamen, Adressen und persönliche Angaben gehören nie ins Repository, auch nicht in Tests oder Beispiele (Beispieladressen aus `192.0.2.0/24`, Domains `example.com`).
- Vor dem Abschluss: `npm run check`, `npm test`, `npm run build` (Node ≥ 22, siehe `.nvmrc`).
- Persönliche Notizen kommen in `CLAUDE.local.md` (steht in `.gitignore`).
