import type { DatabaseSync as Db } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Per require geladen: Vitest 2 schneidet bei `import "node:sqlite"` das Präfix ab.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// Migrationen werden der Reihe nach ausgeführt; PRAGMA user_version merkt den Stand.
// Neue Änderungen nur hinten anhängen, bestehende Einträge nie ändern.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_expires ON sessions(expires_at);
  `,
  // Von der App verwaltete tmux-Sessions (nicht zu verwechseln mit den Login-Sitzungen).
  `
  CREATE TABLE tmux_sessions (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    folder TEXT NOT NULL,
    autostart INTEGER NOT NULL DEFAULT 1,
    resume INTEGER NOT NULL DEFAULT 1,
    started_before INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  `,
  // Passkeys (WebAuthn). id = Credential-ID (base64url), public_key = COSE-Schlüssel.
  `
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL,
    transports TEXT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);
  `,
  // Fremdhosts (per SSH). known_hosts enthält die beim Anlegen bestätigten Host-Schlüssel.
  `
  CREATE TABLE hosts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    address TEXT NOT NULL,
    port INTEGER NOT NULL,
    username TEXT NOT NULL,
    known_hosts TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (address, port, username)
  );
  `,
  // Sessions gehören zu einem Host (host_id 0 = dieser Pi, sonst hosts.id); der Name ist je Host eindeutig.
  // Tabelle neu aufbauen, weil UNIQUE(name) nicht nachträglich geändert werden kann. Ids bleiben erhalten.
  `
  CREATE TABLE tmux_sessions_new (
    id INTEGER PRIMARY KEY,
    host_id INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL COLLATE NOCASE,
    folder TEXT NOT NULL,
    autostart INTEGER NOT NULL DEFAULT 1,
    resume INTEGER NOT NULL DEFAULT 1,
    started_before INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE (host_id, name)
  );
  INSERT INTO tmux_sessions_new (id, name, folder, autostart, resume, started_before, created_at)
    SELECT id, name, folder, autostart, resume, started_before, created_at FROM tmux_sessions;
  DROP TABLE tmux_sessions;
  ALTER TABLE tmux_sessions_new RENAME TO tmux_sessions;
  `,
  // Einstellungen der App (Schlüssel/Wert), z. B. login_mode. Geändert wird nur auf dem Pi per Befehl.
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // Projektordner und Claude-Pfad je Fremdhost (NULL = Vorgabe ~/tmux_projects bzw. ~/.local/bin/claude).
  `
  ALTER TABLE hosts ADD COLUMN projects_dir TEXT;
  ALTER TABLE hosts ADD COLUMN claude_path TEXT;
  `,
  // Anzeigename einer Session nur in der App (NULL = tmux-Name). Der tmux-Name bleibt die Kennung.
  `
  ALTER TABLE tmux_sessions ADD COLUMN display_name TEXT;
  `,
  // Palette je Benutzer: Texte, die ein Klick in die Claude Code Session einfügt (send = 1: mit Enter abschicken).
  `
  CREATE TABLE palette (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    text TEXT NOT NULL,
    send INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX palette_user ON palette (user_id, position);
  `,
  // Leerlauf-Ablauf der Login-Sitzungen: letzte Nutzung (NULL = bei Bestandszeilen gilt created_at).
  `ALTER TABLE sessions ADD COLUMN last_seen INTEGER;`,
];

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") chmodSync(file, 0o600);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

  migrate(db);
  return db;
}

// Führt die Migrationen bis `target` aus (Standard: alle). `target` gibt es nur für Tests mit „alten“ Datenbanken.
export function migrate(db: Db, target = MIGRATIONS.length): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = row.user_version; v < target; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
