# Drittanbieter-Software

SessionHarbor nutzt Open-Source-Pakete aus npm. Beim Stand dieser Datei stehen die direkt und indirekt genutzten Pakete (ohne reine Entwicklungswerkzeuge) unter diesen Lizenzen: MIT (die meisten), BSD-3-Clause, ISC, 0BSD, Apache-2.0, BlueOak-1.0.0 und OFL-1.1. Die vollständige, aktuelle Liste samt Lizenztexten liegt in den Paketen unter `node_modules/` bzw. lässt sich mit einem Lizenzwerkzeug aus `package-lock.json` erzeugen.

Wichtige Pakete: Fastify, `@simplewebauthn/server`, `node-pty` (MIT, Microsoft), `@xterm/xterm` (MIT), React, Vite.

**Schriften** (über `@fontsource` im Programmpaket eingebunden, SIL Open Font License 1.1):

- Manrope, © The Manrope Project Authors
- JetBrains Mono, © JetBrains s.r.o.

Die Lizenztexte der Schriften liegen den Paketen `@fontsource/manrope` und `@fontsource/jetbrains-mono` bei.

**Nicht enthalten:** tmux (ISC-Lizenz) und Claude Code (Software von Anthropic, eigene Nutzungsbedingungen) werden nicht ausgeliefert, sondern auf dem Rechner des Nutzers vorausgesetzt.
