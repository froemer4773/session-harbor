import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { expandHome } from "./ssh.js";

// Einstellungen des Hosts, auf dem die App läuft (Name, Projektordner, Claude-Pfad). Sie liegen in der Tabelle
// `settings` und gelten vor den Vorgaben aus der Konfigurationsdatei des Dienstes (PROJECTS_DIR, CLAUDE_BIN).
// Ohne Eintrag gilt die Vorgabe. Gelesen wird bei jedem Zugriff, eine Änderung wirkt also ohne Neustart.
export const DEFAULT_LOCAL_NAME = "Raspberry Pi";

const KEYS = { name: "local_name", projectsDir: "local_projects_dir", claudeBin: "local_claude_bin" } as const;
export type LocalSetting = keyof typeof KEYS;

export function getSetting(db: DatabaseSync, which: LocalSetting): string | undefined {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEYS[which]) as { value: string } | undefined;
  return row?.value;
}

// undefined löscht den Eintrag (dann gilt wieder die Vorgabe).
export function setSetting(db: DatabaseSync, which: LocalSetting, value: string | undefined): void {
  if (value === undefined) db.prepare("DELETE FROM settings WHERE key = ?").run(KEYS[which]);
  else db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEYS[which], value);
}

export const localName = (db: DatabaseSync): string => getSetting(db, "name") ?? DEFAULT_LOCAL_NAME;

// Konfiguration der Sessions auf diesem Host mit den Einstellungen aus der Datenbank. `projectsDir` und `claudeBin`
// werden bei jedem Lesen frisch aufgelöst („~/“ = Home des App-Benutzers).
export function liveLocalConfig<T extends { projectsDir: string; claudeBin: string }>(db: DatabaseSync, base: T): T {
  const live = { ...base };
  Object.defineProperties(live, {
    projectsDir: { enumerable: true, get: () => expandHome(getSetting(db, "projectsDir") ?? base.projectsDir, homedir()) },
    claudeBin: { enumerable: true, get: () => expandHome(getSetting(db, "claudeBin") ?? base.claudeBin, homedir()) },
  });
  return live;
}
