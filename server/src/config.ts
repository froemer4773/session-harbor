import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Datenordner (SQLite) liegt im Repo-Ordner unter data/ (gitignored), unabhängig vom
// Arbeitsverzeichnis. Überschreibbar mit DATA_DIR.
export function dataDir(): string {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data");
}

// Basisordner für neue Projekte (die App legt Unterordner bei Bedarf an).
export function projectsDir(): string {
  return path.resolve(process.env.PROJECTS_DIR ?? path.join(homedir(), "tmux_projects"));
}

export function claudeBin(): string {
  return process.env.CLAUDE_BIN ?? path.join(homedir(), ".local", "bin", "claude");
}

// Konfigurationsdatei von Claude Code (enthält u. a. die als vertraut markierten Ordner).
export function claudeConfigFile(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir ? path.join(dir, ".claude.json") : path.join(homedir(), ".claude.json");
}

// Obergrenze je hochgeladener Datei in Bytes. Ungültige Werte gelten als nicht gesetzt.
export function maxUploadBytes(): number {
  const raw = process.env.MAX_UPLOAD_BYTES?.trim() ?? "";
  const n = /^\d+$/.test(raw) ? Number(raw) : 0;
  return n > 0 && Number.isSafeInteger(n) ? n : 200 * 1024 * 1024;
}

export function dbFile(): string {
  return path.join(dataDir(), "tmux-manager.db");
}
