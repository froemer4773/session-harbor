import { homedir, userInfo } from "node:os";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { collectHostInfo, parseLogin, type HostDeps, type HostInfo } from "./host.js";
import {
  DEFAULT_CLAUDE_PATH,
  DEFAULT_PROJECTS_DIR,
  expandHome,
  HOST_NAME_RE,
  isValidAddress,
  isValidHostPath,
  isValidPort,
  SSH_USER_RE,
  sshArgs,
  type RunResult,
  type SshDeps,
  type SshTarget,
} from "./ssh.js";
import { remoteTarget, type RemoteSupport, type SessionTarget } from "./sessionTargets.js";
import type { ShellCommand } from "./shell.js";
import { DEFAULT_LOCAL_NAME, getSetting, localName, setSetting } from "./localHost.js";
import type { SessionConfig } from "./tmuxSessions.js";

export const LOCAL_HOST_ID = "pi";
const CACHE_MS = 5_000;
const CHECK_TIMEOUT_MS = 25_000;

interface HostRow extends SshTarget {
  id: number;
  name: string;
  known_hosts: string;
  projects_dir: string | null;
  claude_path: string | null;
}

export type Connection = "ok" | "unreachable" | "hostkey" | "auth";
export type HostCheck = ({ connection: "ok" } & HostInfo) | { connection: Exclude<Connection, "ok">; hint: string };

// Läuft auf dem Fremdhost (per `sh -s` über stdin). Jeder Befehl liest von /dev/null, damit er dem Skript auf
// stdin nichts wegliest. Ausgegeben werden nur Markierungszeilen. Die zwei Pfade des Hosts werden vorn als
// Zuweisungen eingesetzt; sie sind durch isValidHostPath streng geprüft (keine Anführungszeichen, kein „$“).
export function remoteScript(paths: { claudePath?: string | null; projectsDir?: string | null } = {}): string {
  const cp = paths.claudePath ?? DEFAULT_CLAUDE_PATH;
  const pd = paths.projectsDir ?? DEFAULT_PROJECTS_DIR;
  if (!isValidHostPath(cp) || !isValidHostPath(pd)) throw new Error("Ungültiger Pfad für die Prüfung.");
  return `CP='${cp}'; PD='${pd}'
${SCRIPT_BODY}`;
}

const SCRIPT_BODY = `LC_ALL=C; export LC_ALL
case "$CP" in '~/'*) C="$HOME/\${CP#??}" ;; *) C="$CP" ;; esac
case "$PD" in '~/'*) P="$HOME/\${PD#??}" ;; *) P="$PD" ;; esac
echo "USER=$(id -un </dev/null 2>/dev/null)"
echo "HOME=$HOME"
echo "CLAUDE_PATH=$C"
echo "PROJ_PATH=$P"
T=$(command -v tmux 2>/dev/null </dev/null)
if [ -n "$T" ]; then
  echo "TMUX_PATH=$T"
  echo "TMUX_V=$("$T" -V </dev/null 2>/dev/null | head -n 1)"
fi
if [ -x "$C" ]; then
  echo "CLAUDE=1"
  echo "CLAUDE_V=$("$C" --version </dev/null 2>/dev/null | head -n 1)"
  echo "AUTH_BEGIN"
  if command -v timeout >/dev/null 2>&1; then timeout 10 "$C" auth status --json </dev/null 2>/dev/null | head -c 4096
  else "$C" auth status --json </dev/null 2>/dev/null | head -c 4096; fi
  echo
  echo "AUTH_END"
fi
if [ -d "$P" ]; then echo "PROJ_EXISTS=1"; fi
exit 0
`;

// Mit den Vorgaben (für ssh-check und Tests).
export const REMOTE_SCRIPT = remoteScript();

// Ordnet einen fehlgeschlagenen ssh-Aufruf ein (LC_ALL=C, daher englische Meldungen).
export function classifyFailure(r: RunResult): { connection: Exclude<Connection, "ok">; hint: string } {
  const err = r.stderr;
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No (?:\w+ )?host key is known/i.test(err)) {
    return { connection: "hostkey", hint: "Der Host-Schlüssel stimmt nicht mit dem bestätigten Fingerabdruck überein. Host entfernen und neu anlegen, wenn die Änderung beabsichtigt ist." };
  }
  if (/Permission denied/i.test(err)) {
    return { connection: "auth", hint: "Der SSH-Schlüssel der App ist auf dem Host noch nicht eingetragen (authorized_keys)." };
  }
  return {
    connection: "unreachable",
    hint: r.code === null ? "Zeitüberschreitung beim Verbinden." : "Der Host ist nicht erreichbar (SSH-Dienst, Adresse, Netzwerk?).",
  };
}

// Wertet die Markierungszeilen des Prüfskripts aus.
export function parseRemoteOutput(stdout: string): HostInfo {
  const kv = new Map<string, string>();
  let auth = "";
  let inAuth = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (line === "AUTH_BEGIN") inAuth = true;
    else if (line === "AUTH_END") inAuth = false;
    else if (inAuth) auth += line;
    else {
      const i = line.indexOf("=");
      if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1).trim());
    }
  }
  const cut = (s: string | undefined) => (s ? s.slice(0, 100) : undefined);
  const home = kv.get("HOME") ?? "";
  const claudeInstalled = kv.get("CLAUDE") === "1";
  const tmuxPath = kv.get("TMUX_PATH");
  const tmuxV = cut(kv.get("TMUX_V"));
  const claudeV = cut(kv.get("CLAUDE_V"));
  return {
    tmux: { installed: !!tmuxPath, ...(tmuxV ? { version: tmuxV } : {}), ...(tmuxPath ? { path: cut(tmuxPath) } : {}) },
    claude: { installed: claudeInstalled, ...(claudeV ? { version: claudeV } : {}), path: cut(kv.get("CLAUDE_PATH")) ?? `${home}/.local/bin/claude` },
    login: claudeInstalled ? parseLogin(auth.trim()) : { state: "nicht installiert" },
    user: {
      name: cut(kv.get("USER")) ?? "?",
      home: cut(home) ?? "",
      projectsDir: cut(kv.get("PROJ_PATH")) ?? `${home}/tmux_projects`,
      projectsDirExists: kv.get("PROJ_EXISTS") === "1",
    },
  };
}

export interface HostsConfig {
  ssh: SshDeps;
  local: HostDeps;
  /** Konfiguration der Sessions auf diesem Host (liest Projektordner und Claude-Pfad der App frisch). */
  sessions: Pick<SessionConfig, "projectsDir" | "claudeBin">;
  /** Vorgaben aus der Konfigurationsdatei des Dienstes (gelten, solange in der App nichts eingetragen ist). */
  defaults: Pick<SessionConfig, "projectsDir" | "claudeBin">;
}

export interface HostsApi extends RemoteSupport {
  /** Shell-Befehl für einen Fremdhost; undefined, wenn es den Host nicht gibt. */
  resolveShell(hostId: string): Promise<ShellCommand | undefined>;
}

const SESSION_CMD_TIMEOUT_MS = 20_000;

export function registerHosts(app: FastifyInstance, db: DatabaseSync, cfg: HostsConfig): HostsApi {
  const { ssh } = cfg;
  const changeListeners: ((hostId: number) => void)[] = [];
  // Der Name dieses Hosts (auch ein in der App geänderter) und die Kennung „pi“ sind für Fremdhosts tabu.
  const reservedName = (name: string) => [localName(db), DEFAULT_LOCAL_NAME, LOCAL_HOST_ID].some((r) => r.toLowerCase() === name.toLowerCase());

  const getRow = (id: string): HostRow | undefined =>
    /^\d+$/.test(id)
      ? (db.prepare("SELECT id, name, address, port, username, known_hosts, projects_dir, claude_path FROM hosts WHERE id = ?").get(Number(id)) as unknown as HostRow | undefined)
      : undefined;

  async function connectArgs(row: HostRow, extra: { tty?: boolean; command?: string[] }) {
    const { keyFile } = await ssh.ensureKey();
    const knownHostsFile = ssh.writeKnownHosts(row.id, row.known_hosts);
    return sshArgs({ target: { address: row.address, port: row.port, username: row.username }, keyFile, knownHostsFile, ...extra });
  }

  async function check(row: HostRow): Promise<HostCheck> {
    let r: RunResult;
    try {
      const script = remoteScript({ claudePath: row.claude_path, projectsDir: row.projects_dir });
      r = await ssh.run(await connectArgs(row, { command: ["sh", "-s"] }), { input: script, timeout: CHECK_TIMEOUT_MS });
    } catch (err) {
      app.log.error({ err, host: row.id }, "Host-Prüfung konnte nicht gestartet werden");
      return { connection: "unreachable", hint: "Die Prüfung konnte nicht gestartet werden (siehe Log)." };
    }
    if (r.code !== 0) return classifyFailure(r);
    return { connection: "ok", ...parseRemoteOutput(r.stdout) };
  }

  // Kurz zwischenspeichern; gleichzeitige Anfragen teilen sich eine Abfrage.
  const cache = new Map<string, { at: number; value: Promise<HostCheck> }>();
  function cached(key: string, fn: () => Promise<HostCheck>): Promise<HostCheck> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at <= CACHE_MS) return hit.value;
    const value = fn();
    cache.set(key, { at: now, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  // Ziel für tmux-Sessions auf einem Fremdhost; je Host nur einmal gebaut (merkt sich den Home-Ordner).
  const targets = new Map<number, SessionTarget>();
  function resolveTarget(hostNum: number): SessionTarget | undefined {
    const known = targets.get(hostNum);
    if (known) return known;
    const row = getRow(String(hostNum));
    if (!row) return undefined;
    const target = remoteTarget({
      exec: async (command) => ssh.run(await connectArgs(row, { command: [command] }), { timeout: SESSION_CMD_TIMEOUT_MS }),
      attachArgs: async (command) => ({ file: "ssh", args: await connectArgs(row, { tty: true, command: [command] }) }),
      ...(row.projects_dir ? { projectsDir: row.projects_dir } : {}),
      ...(row.claude_path ? { claudePath: row.claude_path } : {}),
    });
    targets.set(hostNum, target);
    return target;
  }

  // Was fehlt, bevor auf dem Host eine Session angelegt werden kann? (Anlegen verlangt tmux und Claude Code.)
  async function requirements(hostNum: number): Promise<string | undefined> {
    const row = getRow(String(hostNum));
    if (!row) return "Host nicht gefunden.";
    const c = await cached(String(row.id), () => check(row));
    if (c.connection !== "ok") return `Der Host ist nicht verfügbar: ${c.hint}`;
    if (!c.tmux.installed) return "tmux fehlt auf dem Host. Im Reiter Shell installieren (z. B. sudo apt install tmux).";
    if (!c.claude.installed) return `Claude Code fehlt auf dem Host (erwartet unter ${c.claude.path}). Im Reiter Shell installieren.`;
    return undefined;
  }

  app.get("/api/hosts", async () => {
    const rows = db.prepare("SELECT id, name, address, port, username, projects_dir, claude_path FROM hosts ORDER BY name").all() as unknown as Omit<HostRow, "known_hosts">[];
    return [
      { id: LOCAL_HOST_ID, name: localName(db), kind: "local", projectsDir: cfg.sessions.projectsDir, claudePath: cfg.sessions.claudeBin },
      ...rows.map((r) => ({
        id: String(r.id),
        name: r.name,
        kind: "ssh",
        address: r.address,
        port: r.port,
        username: r.username,
        projectsDir: r.projects_dir ?? DEFAULT_PROJECTS_DIR,
        claudePath: r.claude_path ?? DEFAULT_CLAUDE_PATH,
      })),
    ];
  });

  app.get("/api/hosts/ssh-key", async (_req, reply) => {
    try {
      return { publicKey: (await ssh.ensureKey()).publicKey };
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : "Schlüssel nicht verfügbar" });
    }
  });

  const hostBody = {
    type: "object",
    required: ["address", "port"],
    properties: { address: { type: "string", maxLength: 253 }, port: { type: "integer" } },
  };

  // Holt die Host-Schlüssel zum Vergleich. Der Fingerabdruck wird auf dem Host selbst nachgeprüft.
  app.post("/api/hosts/scan", { schema: { body: { ...hostBody, additionalProperties: false } } }, async (req, reply) => {
    const { address, port } = req.body as { address: string; port: number };
    if (!isValidAddress(address)) return reply.code(400).send({ error: "Ungültige Adresse." });
    if (!isValidPort(port)) return reply.code(400).send({ error: "Ungültiger Port." });
    const keys = await ssh.scanHostKeys(address, port);
    if (keys.length === 0) return reply.code(502).send({ error: "Keine Antwort vom SSH-Dienst (Adresse, Port, Netzwerk?)." });
    return { keys: keys.map((k) => ({ type: k.type, fingerprint: k.fingerprint })) };
  });

  app.post(
    "/api/hosts",
    {
      schema: {
        body: {
          type: "object",
          required: ["name", "address", "port", "username", "fingerprint"],
          additionalProperties: false,
          properties: {
            name: { type: "string", maxLength: 40 },
            address: { type: "string", maxLength: 253 },
            port: { type: "integer" },
            username: { type: "string", maxLength: 32 },
            fingerprint: { type: "string", maxLength: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      // Hosts anlegen und ändern (Adresse, Benutzer, Claude-Pfad) wirkt wie die Shell: frische Bestätigung nötig.
      if (!req.reauthed) return reply.code(403).send({ error: "reauth" });
      const b = req.body as { name: string; address: string; port: number; username: string; fingerprint: string };
      if (!HOST_NAME_RE.test(b.name)) return reply.code(400).send({ error: "Name: 1–40 Zeichen (Buchstaben, Ziffern, Leerzeichen, . _ -)." });
      if (!isValidAddress(b.address)) return reply.code(400).send({ error: "Ungültige Adresse." });
      if (!isValidPort(b.port)) return reply.code(400).send({ error: "Ungültiger Port." });
      if (!SSH_USER_RE.test(b.username)) return reply.code(400).send({ error: "Ungültiger Benutzername." });
      if (reservedName(b.name)) {
        return reply.code(409).send({ error: "Dieser Name ist schon vergeben." });
      }

      // Schlüsselmaterial kommt nie aus dem Browser: neu abrufen und nur speichern, wenn der bestätigte Fingerabdruck dabei ist.
      const keys = await ssh.scanHostKeys(b.address, b.port);
      // Gespeichert wird nur der Schlüssel, dessen Fingerabdruck bestätigt wurde, nicht alles, was der Host sonst noch anbietet.
      const confirmed = keys.filter((k) => k.fingerprint === b.fingerprint);
      if (confirmed.length === 0) {
        return reply.code(409).send({ error: "Der Fingerabdruck stimmt nicht mehr (oder der Host antwortet nicht). Bitte neu abrufen und vergleichen." });
      }

      try {
        const res = db
          .prepare("INSERT INTO hosts (name, address, port, username, known_hosts, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(b.name, b.address, b.port, b.username, confirmed.map((k) => k.line).join("\n"), Date.now());
        app.log.info({ host: Number(res.lastInsertRowid), address: b.address, user: req.user?.username }, "Host angelegt");
        return reply.code(201).send({ id: String(res.lastInsertRowid) });
      } catch (err) {
        if (String((err as Error).message).includes("UNIQUE")) {
          return reply.code(409).send({ error: "Einen Host mit diesem Namen oder dieser Adresse und diesem Benutzer gibt es schon." });
        }
        throw err;
      }
    },
  );

  // Der Host, auf dem die App läuft: nur Name, Projektordner und Claude-Pfad (Adresse, Port und Benutzer gibt es nicht).
  // Eingetragene Werte gehen vor der Konfigurationsdatei des Dienstes; gleicht ein Wert der Vorgabe, wird der Eintrag gelöscht.
  async function patchLocal(
    b: { name: string; address?: string; port?: number; username?: string; projectsDir: string; claudePath: string; fingerprint?: string },
    reply: FastifyReply,
    user: string | undefined,
  ) {
    if (b.address !== undefined || b.port !== undefined || b.username !== undefined || b.fingerprint !== undefined) {
      return reply.code(400).send({ error: "Für diesen Host gibt es keine Adresse, keinen Port und keinen SSH-Benutzer." });
    }
    if (!HOST_NAME_RE.test(b.name)) return reply.code(400).send({ error: "Name: 1–40 Zeichen (Buchstaben, Ziffern, Leerzeichen, . _ -)." });
    // Was schon gilt (aktueller Wert oder Vorgabe aus der Konfigurationsdatei), muss die Pfadregeln nicht erfüllen.
    const unchanged = (v: string, ...known: string[]) => known.includes(v) || known.map((k) => expandHome(k, homedir())).includes(expandHome(v, homedir()));
    if (!unchanged(b.projectsDir, cfg.sessions.projectsDir, cfg.defaults.projectsDir) && !isValidHostPath(b.projectsDir)) {
      return reply.code(400).send({ error: "Projektordner: absoluter Pfad oder mit ~/ am Anfang (Buchstaben, Ziffern, . _ - und /)." });
    }
    if (!unchanged(b.claudePath, cfg.sessions.claudeBin, cfg.defaults.claudeBin) && !isValidHostPath(b.claudePath)) {
      return reply.code(400).send({ error: "Claude-Pfad: absoluter Pfad oder mit ~/ am Anfang (Buchstaben, Ziffern, . _ - und /)." });
    }
    if (b.name.toLowerCase() === LOCAL_HOST_ID || db.prepare("SELECT 1 FROM hosts WHERE name = ?").get(b.name)) {
      return reply.code(409).send({ error: "Dieser Name ist schon vergeben." });
    }
    const home = homedir();
    const newProjects = expandHome(b.projectsDir, home);
    if (newProjects !== cfg.sessions.projectsDir) {
      // Wie bei Fremdhosts: Die Ordner der Sessions werden relativ zum Projektordner aufgelöst.
      const n = (db.prepare("SELECT COUNT(*) AS n FROM tmux_sessions WHERE host_id = 0").get() as { n: number }).n;
      if (n > 0) {
        return reply.code(409).send({ error: `Der Projektordner lässt sich nicht ändern, solange es ${n} Claude Code Session${n === 1 ? "" : "s"} in der App gibt. Erst die Sessions entfernen oder die Ordner verschieben und neu anlegen.` });
      }
    }
    const keep = (value: string, fallback: string) => (expandHome(value, home) === expandHome(fallback, home) ? undefined : value);
    setSetting(db, "name", b.name === DEFAULT_LOCAL_NAME ? undefined : b.name);
    setSetting(db, "projectsDir", keep(b.projectsDir, cfg.defaults.projectsDir));
    setSetting(db, "claudeBin", keep(b.claudePath, cfg.defaults.claudeBin));
    cache.delete(LOCAL_HOST_ID);
    for (const l of changeListeners) l(0);
    app.log.info({ host: LOCAL_HOST_ID, user }, "Lokaler Host geändert");
    return { ok: true };
  }

  // Host ändern. Ändert sich Adresse oder Port, gilt der gemerkte Fingerabdruck nicht mehr: dann muss der Browser
  // einen neu abgerufenen und verglichenen Fingerabdruck mitschicken, und der Server holt die Schlüssel selbst neu.
  app.patch(
    "/api/hosts/:id",
    {
      schema: {
        body: {
          type: "object",
          required: ["name", "projectsDir", "claudePath"],
          additionalProperties: false,
          properties: {
            name: { type: "string", maxLength: 40 },
            address: { type: "string", maxLength: 253 },
            port: { type: "integer" },
            username: { type: "string", maxLength: 32 },
            projectsDir: { type: "string", maxLength: 200 },
            claudePath: { type: "string", maxLength: 200 },
            fingerprint: { type: "string", maxLength: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      if (!req.reauthed) return reply.code(403).send({ error: "reauth" });
      const { id } = req.params as { id: string };
      type Body = { name: string; address?: string; port?: number; username?: string; projectsDir: string; claudePath: string; fingerprint?: string };
      if (id === LOCAL_HOST_ID) return patchLocal(req.body as Body, reply, req.user?.username);
      const row = getRow(id);
      if (!row) return reply.code(404).send({ error: "Host nicht gefunden" });
      const b = req.body as Body & { address: string; port: number; username: string };
      if (b.address === undefined || b.port === undefined || b.username === undefined) {
        return reply.code(400).send({ error: "Adresse, Port und Benutzer fehlen." });
      }
      if (!HOST_NAME_RE.test(b.name)) return reply.code(400).send({ error: "Name: 1–40 Zeichen (Buchstaben, Ziffern, Leerzeichen, . _ -)." });
      if (!isValidAddress(b.address)) return reply.code(400).send({ error: "Ungültige Adresse." });
      if (!isValidPort(b.port)) return reply.code(400).send({ error: "Ungültiger Port." });
      if (!SSH_USER_RE.test(b.username)) return reply.code(400).send({ error: "Ungültiger Benutzername." });
      if (!isValidHostPath(b.projectsDir)) return reply.code(400).send({ error: "Projektordner: absoluter Pfad oder mit ~/ am Anfang (Buchstaben, Ziffern, . _ - und /)." });
      if (!isValidHostPath(b.claudePath)) return reply.code(400).send({ error: "Claude-Pfad: absoluter Pfad oder mit ~/ am Anfang (Buchstaben, Ziffern, . _ - und /)." });
      if (reservedName(b.name)) {
        return reply.code(409).send({ error: "Dieser Name ist schon vergeben." });
      }

      // Die Ordner der Sessions werden relativ zum Projektordner aufgelöst, und „~/“ zeigt auf das Home des SSH-Benutzers.
      // Ein anderer Ordner oder ein anderes Home würde beim nächsten Start leer angelegt, und Claude fände seinen Verlauf nicht mehr.
      const oldProjects = row.projects_dir ?? DEFAULT_PROJECTS_DIR;
      const n = (db.prepare("SELECT COUNT(*) AS n FROM tmux_sessions WHERE host_id = ?").get(row.id) as { n: number }).n;
      const sessions = `${n} Claude Code Session${n === 1 ? "" : "s"}`;
      if (n > 0 && b.projectsDir !== oldProjects) {
        return reply.code(409).send({ error: `Der Projektordner lässt sich nicht ändern, solange der Host ${sessions} in der App hat. Erst die Sessions entfernen oder die Ordner auf dem Host verschieben und neu anlegen.` });
      }
      if (n > 0 && b.username !== row.username && b.projectsDir.startsWith("~/")) {
        return reply.code(409).send({ error: `Den SSH-Benutzer kannst du nicht ändern, solange der Host ${sessions} in der App hat und der Projektordner mit ~/ beginnt: Er zeigt beim neuen Benutzer auf ein anderes Home. Mit einem absoluten Projektordner (z. B. /home/pi/tmux_projects) geht es.` });
      }

      let knownHosts = row.known_hosts;
      if (b.address !== row.address || b.port !== row.port) {
        if (!b.fingerprint) {
          return reply.code(409).send({ error: "Adresse oder Port haben sich geändert: Fingerabdruck neu abrufen und bestätigen.", fingerprintRequired: true });
        }
        const keys = await ssh.scanHostKeys(b.address, b.port);
        const confirmed = keys.filter((k) => k.fingerprint === b.fingerprint);
        if (confirmed.length === 0) {
          return reply.code(409).send({ error: "Der Fingerabdruck stimmt nicht mehr (oder der Host antwortet nicht). Bitte neu abrufen und vergleichen." });
        }
        knownHosts = confirmed.map((k) => k.line).join("\n");
      }

      try {
        db.prepare("UPDATE hosts SET name = ?, address = ?, port = ?, username = ?, known_hosts = ?, projects_dir = ?, claude_path = ? WHERE id = ?").run(
          b.name,
          b.address,
          b.port,
          b.username,
          knownHosts,
          b.projectsDir === DEFAULT_PROJECTS_DIR ? null : b.projectsDir,
          b.claudePath === DEFAULT_CLAUDE_PATH ? null : b.claudePath,
          row.id,
        );
      } catch (err) {
        if (String((err as Error).message).includes("UNIQUE")) {
          return reply.code(409).send({ error: "Einen Host mit diesem Namen oder dieser Adresse und diesem Benutzer gibt es schon." });
        }
        throw err;
      }
      // Gemerkter Stand (Prüfung, Home-Ordner, ssh-Ziel mit alter Adresse) gilt nicht mehr.
      cache.delete(id);
      targets.delete(row.id);
      for (const l of changeListeners) l(row.id);
      app.log.info({ host: row.id, address: b.address, user: req.user?.username }, "Host geändert");
      return { ok: true };
    },
  );

  app.delete("/api/hosts/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: "Host nicht gefunden" });
    // Die Session-Einträge des Hosts gehen mit; laufende tmux-Sessions auf dem Host bleiben unberührt.
    db.prepare("DELETE FROM tmux_sessions WHERE host_id = ?").run(row.id);
    db.prepare("DELETE FROM hosts WHERE id = ?").run(row.id);
    ssh.removeKnownHosts(row.id);
    cache.delete(id);
    targets.delete(row.id);
    for (const l of changeListeners) l(row.id);
    app.log.info({ host: row.id, user: req.user?.username }, "Host entfernt");
    return { ok: true };
  });

  app.get("/api/hosts/:id/info", async (req, reply) => {
    const { id } = req.params as { id: string };
    reply.header("cache-control", "no-store");
    if (id === LOCAL_HOST_ID) {
      return cached(id, async () => ({ connection: "ok", ...(await collectHostInfo(cfg.local)) }));
    }
    const row = getRow(id);
    if (!row) return reply.code(404).send({ error: "Host nicht gefunden" });
    return cached(id, () => check(row));
  });

  return {
    resolve: resolveTarget,
    requirements,
    onHostChanged: (listener) => void changeListeners.push(listener),
    async resolveShell(hostId) {
      const row = getRow(hostId);
      if (!row) return undefined;
      return { file: "ssh", args: await connectArgs(row, { tty: true }), cwd: userInfo().homedir };
    },
  };
}
