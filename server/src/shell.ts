import { userInfo } from "node:os";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { bridgePty, clampSize, CLOSE_NOT_FOUND, CLOSE_REAUTH, CLOSE_SETUP_FAILED, type SpawnPty } from "./ptyBridge.js";

// Heute gibt es nur diesen Pi als Host. Spätere Hosts bekommen eigene IDs aus der Datenbank.
export { LOCAL_HOST_ID } from "./hosts.js";
import { LOCAL_HOST_ID } from "./hosts.js";

export interface ShellCommand {
  file: string;
  args: string[];
  cwd: string;
}

// Login-Shell des Benutzers, unter dem die App läuft (kein root, siehe Dienstdatei).
export function loginShell(): ShellCommand {
  const info = userInfo();
  return { file: info.shell || process.env.SHELL || "/bin/bash", args: ["-l"], cwd: info.homedir };
}

// req.ip wirft, wenn es keinen echten Socket gibt (Tests); für das Log reicht dann „unbekannt“.
function clientIp(req: FastifyRequest): string {
  try {
    return req.ip;
  } catch {
    return "unbekannt";
  }
}

export interface ShellConfig {
  spawnPty: SpawnPty;
  maxShells?: number;
  command?: ShellCommand;
  /** Shell-Befehl für Fremdhosts (ssh); undefined, wenn es den Host nicht gibt. */
  resolveRemote?: (hostId: string) => Promise<ShellCommand | undefined>;
}

// Terminal auf dem Host selbst (statt in einer tmux-Session). Vor dem Öffnen muss die Person ihr Passwort
// erneut bestätigt haben (POST /api/auth/reauth). Geloggt werden nur Öffnen und Schließen, keine Eingaben.
export function registerShell(app: FastifyInstance, cfg: ShellConfig): void {
  const max = cfg.maxShells ?? 4;
  const counter = { open: 0 };

  app.get(
    "/api/hosts/:host/shell",
    {
      websocket: true,
      schema: {
        params: { type: "object", required: ["host"], properties: { host: { type: "string", maxLength: 64 } } },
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
      const { host } = req.params as { host: string };
      const q = req.query as { cols?: number; rows?: number };
      let command: ShellCommand | undefined;

      await bridgePty(socket, req, {
        kind: "Shell",
        sessionValid: () => app.sessionValid(req),
        ctx: { host, user: req.user?.username, ip: clientIp(req) },
        size: clampSize(q.cols ?? 80, q.rows ?? 24),
        counter,
        max,
        beforeLimit: async () => {
          // Zuerst die Passwort-Bestätigung: ohne sie wird nichts vorbereitet (kein Schlüssel, keine Dateien).
          if (!req.reauthed) return { code: CLOSE_REAUTH, reason: "Passwort-Bestätigung nötig" };
          try {
            command = host === LOCAL_HOST_ID ? (cfg.command ?? loginShell()) : await cfg.resolveRemote?.(host);
          } catch (err) {
            req.log.error({ err, host }, "Shell konnte nicht vorbereitet werden");
            return { code: CLOSE_SETUP_FAILED, reason: "Verbindung konnte nicht vorbereitet werden" };
          }
          if (!command) return { code: CLOSE_NOT_FOUND, reason: "Host nicht gefunden" };
          return undefined;
        },
        spawn: (size) => {
          const c = command!;
          return cfg.spawnPty(c.file, c.args, size, { cwd: c.cwd });
        },
      });
    },
  );
}
