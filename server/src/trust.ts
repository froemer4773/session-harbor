import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

// Trägt einen Ordner in der Claude-Code-Konfiguration als vertraut ein
// (projects[PFAD].hasTrustDialogAccepted = true), damit beim Start keine Vertrauensfrage erscheint.
// Ändert nur dieses eine Feld. Ist die Datei nicht lesbar oder hat sie eine unerwartete Form,
// wird sie nicht angefasst und ein Fehler geworfen.
export function trustFolder(configFile: string, folder: string): void {
  const raw = readFileSync(configFile, "utf8");
  const mode = statSync(configFile).mode & 0o777;

  const config: unknown = JSON.parse(raw);
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error("Claude-Konfiguration hat eine unerwartete Form.");
  }
  const root = config as Record<string, unknown>;

  const projects = root.projects ?? {};
  if (typeof projects !== "object" || projects === null || Array.isArray(projects)) {
    throw new Error("Claude-Konfiguration: „projects“ hat eine unerwartete Form.");
  }
  const map = projects as Record<string, unknown>;

  const entry = map[folder] ?? {};
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error("Claude-Konfiguration: Projekteintrag hat eine unerwartete Form.");
  }
  (entry as Record<string, unknown>).hasTrustDialogAccepted = true;
  map[folder] = entry;
  root.projects = map;

  // Atomar ersetzen: Temporärdatei im selben Ordner, gleiche Zugriffsrechte, dann umbenennen.
  const tmp = path.join(path.dirname(configFile), `.claude.json.session-harbor-${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(root, null, 2), { mode });
  renameSync(tmp, configFile);
}
