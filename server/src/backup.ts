import { sendError } from "./errors.js";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { LOCAL_HOST_NUM, localTarget, type LocalTargetConfig, type RemoteSupport } from "./sessionTargets.js";
import { cleanDisplayName, DISPLAY_NAME_MAX, parseHostId } from "./tmuxSessions.js";

// Gleiche Regeln wie beim Anlegen einer Session (siehe tmuxSessions.ts).
const NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$";
const FORMAT = "tmux-manager-config";
const VERSION = 1;
const MAX_SESSIONS = 200;

interface ExportRow {
  name: string;
  folder: string;
  autostart: number;
  resume: number;
  display_name: string | null;
}

interface ImportSession {
  name: string;
  displayName?: string;
  folder?: string;
  autostart?: boolean;
  resume?: boolean;
}

// Sicherung der Konfiguration als Datei. Enthält nur die Session-Einstellungen: keine
// Passwörter, Passkeys oder Login-Sitzungen, und keinen Zustand wie "schon einmal gestartet".
// Gilt je Host: ?host=pi (Standard) oder ?host=NUMMER.
export function registerBackup(
  app: FastifyInstance,
  db: DatabaseSync,
  local: LocalTargetConfig & { localSessions?: boolean },
  remote?: RemoteSupport,
): void {
  const hostQuery = {
    type: "object",
    properties: { host: { type: "string", pattern: "^(pi|[1-9][0-9]*)$" } },
  };

  app.get("/api/config/export", { schema: { querystring: hostQuery } }, async (req, reply) => {
    const hostNum = parseHostId((req.query as { host?: string }).host)!;
    if (hostNum !== LOCAL_HOST_NUM && !remote?.resolve(hostNum)) return sendError(reply, 404, "hosts.notFound", "Host not found.");
    const rows = db
      .prepare("SELECT name, folder, autostart, resume, display_name FROM tmux_sessions WHERE host_id = ? ORDER BY name")
      .all(hostNum) as unknown as ExportRow[];
    const now = new Date();
    const payload = {
      format: FORMAT,
      version: VERSION,
      exportedAt: now.toISOString(),
      sessions: rows.map((r) => ({
        name: r.name,
        folder: r.folder,
        autostart: r.autostart === 1,
        resume: r.resume === 1,
        // Nur wenn gesetzt; alte Sicherungen ohne das Feld bleiben gültig (Version 1).
        ...(r.display_name ? { displayName: r.display_name } : {}),
      })),
    };
    return reply
      .header("content-type", "application/json; charset=utf-8")
      .header(
        "content-disposition",
        `attachment; filename="tmux-manager-config-${now.toISOString().slice(0, 10)}.json"`,
      )
      .header("cache-control", "no-store")
      .send(JSON.stringify(payload, null, 2) + "\n");
  });

  // Legt Sessions aus einer Sicherung an. Vorhandene Namen werden nie überschrieben, und es wird
  // nichts gestartet (Autostart greift erst beim nächsten Start der App).
  app.post(
    "/api/config/import",
    {
      schema: {
        querystring: hostQuery,
        body: {
          type: "object",
          required: ["format", "version", "sessions"],
          properties: {
            format: { type: "string", const: FORMAT },
            version: { type: "integer", const: VERSION },
            sessions: {
              type: "array",
              maxItems: MAX_SESSIONS,
              items: {
                type: "object",
                required: ["name"],
                additionalProperties: false,
                properties: {
                  name: { type: "string", pattern: NAME_PATTERN },
                  folder: { type: "string", pattern: NAME_PATTERN },
                  autostart: { type: "boolean" },
                  resume: { type: "boolean" },
                  displayName: { type: "string", maxLength: DISPLAY_NAME_MAX * 2 },
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const { sessions } = req.body as { sessions: ImportSession[] };
      const hostNum = parseHostId((req.query as { host?: string }).host)!;
      const target = hostNum === LOCAL_HOST_NUM ? localTarget(local) : remote?.resolve(hostNum);
      if (!target) return sendError(reply, 404, "hosts.notFound", "Host not found.");
      if (hostNum === LOCAL_HOST_NUM && local.localSessions === false) {
        return sendError(reply, 409, "sessions.localDisabled", "Claude Code sessions are turned off on this host. Add another host and create them there.");
      }
      // Bestehende tmux-Sessions (z. B. aus den alten Diensten) nie anfassen.
      let inTmux: Set<string>;
      try {
        inTmux = await target.tmux.listNames();
      } catch (err) {
        if (hostNum === LOCAL_HOST_NUM) throw err;
        req.log.error({ err, host: hostNum }, "Import: Host nicht erreichbar");
        return sendError(reply, 502, "backup.hostUnreachable", "The host is not reachable, the backup was not imported.");
      }

      let created = 0;
      const skipped: { name: string; reason: string; code: string }[] = [];
      const exists = db.prepare("SELECT 1 FROM tmux_sessions WHERE host_id = ? AND name = ?");
      const insert = db.prepare(
        `INSERT INTO tmux_sessions (host_id, name, folder, autostart, resume, created_at, display_name)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      db.exec("BEGIN");
      try {
        for (const s of sessions) {
          if (exists.get(hostNum, s.name)) {
            skipped.push({ name: s.name, reason: "A Claude Code session with this name already exists.", code: "backup.skipExists" });
          } else if (inTmux.has(s.name)) {
            skipped.push({ name: s.name, reason: "A Claude Code session with this name is already running in tmux.", code: "backup.skipInTmux" });
          } else {
            insert.run(
              hostNum,
              s.name,
              s.folder ?? s.name,
              s.autostart === false ? 0 : 1,
              s.resume === false ? 0 : 1,
              Date.now(),
              // Ungültiger Anzeigename (Steuerzeichen, zu lang) wird ignoriert, die Session trotzdem angelegt.
              (s.displayName === undefined ? null : cleanDisplayName(s.displayName)) ?? null,
            );
            created += 1;
          }
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return { created, skipped };
    },
  );
}
