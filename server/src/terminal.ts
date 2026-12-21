import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { TargetResolver } from "./sessionTargets.js";
import {
  bridgePty,
  clampSize,
  CLOSE_NOT_FOUND,
  CLOSE_NOT_RUNNING,
  CLOSE_SETUP_FAILED,
  type SpawnPty,
} from "./ptyBridge.js";

// Rückwärtskompatibel: Schnittstelle, Close-Codes und Attrappen kommen jetzt aus ptyBridge.ts.
export {
  CLOSE_BAD_MESSAGE,
  CLOSE_BUSY,
  CLOSE_NOT_FOUND,
  CLOSE_NOT_RUNNING,
  type PtyProcess,
  type SpawnPty,
} from "./ptyBridge.js";

// Nur die nötigen Variablen an den Prozess weitergeben, nicht die ganze Umgebung der App.
const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMUX_TMPDIR"];

export const realSpawnPty: SpawnPty = async (file, args, size, opts) => {
  const pty = (await import("node-pty")).default;
  const env: Record<string, string> = { TERM: "xterm-256color" };
  for (const key of PASS_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return pty.spawn(file, args, {
    name: "xterm-256color",
    cols: size.cols,
    rows: size.rows,
    env,
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
  });
};

export interface TerminalConfig {
  /** Ziel einer Session je Host (0 = dieser Pi). */
  resolve: TargetResolver;
  spawnPty: SpawnPty;
  maxTerminals?: number;
}

export function registerTerminal(app: FastifyInstance, db: DatabaseSync, cfg: TerminalConfig): void {
  const max = cfg.maxTerminals ?? 8;
  const counter = { open: 0 };

  app.get(
    "/api/sessions/:id/terminal",
    {
      websocket: true,
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "integer", minimum: 1 } },
        },
        querystring: {
          type: "object",
          properties: {
            cols: { type: "integer", minimum: 1, maximum: 10000 },
            rows: { type: "integer", minimum: 1, maximum: 10000 },
          },
        },
      },
    },
    async (socket, req) => {
      const { id } = req.params as { id: number };
      const q = req.query as { cols?: number; rows?: number };
      let name = "";
      let target: ReturnType<TargetResolver>;

      await bridgePty(socket, req, {
        kind: "Terminal",
        sessionValid: () => app.sessionValid(req),
        ctx: { session: "?" },
        size: clampSize(q.cols ?? 80, q.rows ?? 24),
        counter,
        max,
        beforeLimit: (ctx) => {
          const row = db.prepare("SELECT name, host_id FROM tmux_sessions WHERE id = ?").get(id) as
            | { name: string; host_id: number }
            | undefined;
          if (!row) return { code: CLOSE_NOT_FOUND, reason: "Session nicht gefunden" };
          target = cfg.resolve(row.host_id);
          if (!target) return { code: CLOSE_NOT_FOUND, reason: "Host nicht gefunden" };
          name = row.name;
          ctx.session = row.name;
          ctx.host = row.host_id;
          return undefined;
        },
        afterLimit: async () => {
          let names: Set<string>;
          try {
            names = await target!.tmux.listNames();
          } catch (err) {
            req.log.error({ err }, "Terminal: tmux nicht erreichbar");
            return { code: CLOSE_SETUP_FAILED, reason: "Host nicht erreichbar" };
          }
          return names.has(name) ? undefined : { code: CLOSE_NOT_RUNNING, reason: "Session läuft nicht" };
        },
        spawn: async (size) => {
          const a = await target!.attach(name);
          return cfg.spawnPty(a.file, a.args, size);
        },
      });
    },
  );
}
