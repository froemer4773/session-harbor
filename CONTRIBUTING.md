# Mitmachen

Fehlermeldungen, Ideen und Verbesserungen sind willkommen.

- **Fehler und Wünsche:** als Issue, mit der Version, dem System (Distribution, Node-, tmux-Version) und – wenn möglich – den Schritten zum Nachstellen und dem Log (`journalctl --user -u tmux-manager`). **Bitte keine Zugangsdaten, Schlüssel, Hostnamen oder Adressen in Issues posten.**
- **Sicherheitslücken:** nicht öffentlich, siehe [SECURITY.md](SECURITY.md).
- **Code:** Vor größeren Änderungen bitte zuerst ein Issue. Regeln für den Code stehen in [CLAUDE.md](CLAUDE.md), der Aufbau in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md). Vor dem Pull Request müssen `npm run check`, `npm test` und `npm run build` fehlerfrei laufen (Node ≥ 22). Tests nutzen Attrappen und starten nie echtes tmux oder ssh.
- **Sprache:** Oberfläche, Kommentare und Doku sind deutsch. Issues und Pull Requests sind auf Deutsch oder Englisch möglich.

## Lizenz von Beiträgen

Das Projekt steht unter der [PolyForm Shield License 1.0.0](LICENSE). Mit einem Pull Request erklärst du, dass du die Rechte an deinem Beitrag hast und ihn unter dieser Lizenz zur Verfügung stellst. Du räumst dem Lizenzgeber außerdem das Recht ein, ihn auch unter späteren oder anderen Lizenzen des Projekts zu veröffentlichen (damit sich die Lizenz später ändern lässt, ohne alle Beitragenden einzeln fragen zu müssen). Wenn du damit nicht einverstanden bist, reiche den Beitrag bitte nicht ein.

*Hinweis für den Betreiber: Dieser Absatz ist ein Entwurf und keine Rechtsberatung. Vor einer breiten Öffnung für Beiträge sollte er geprüft werden.*
