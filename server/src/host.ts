import { execFile } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";

const execFileAsync = promisify(execFile);

const CACHE_MS = 5_000;
const VERSION_TIMEOUT_MS = 5_000;
const LOGIN_TIMEOUT_MS = 10_000;

export type RunResult = { stdout: string };
// Führt eine Datei mit Argumenten aus (nie über eine Shell). Schlägt bei Exit-Code != 0 fehl;
// der Fehler darf `stdout` tragen.
export type Run = (file: string, args: string[], opts: { timeout: number }) => Promise<RunResult>;

export interface HostDeps {
  run: Run;
  /** Sucht eine ausführbare Datei im PATH (tmux). */
  findExecutable(name: string): string | undefined;
  claudeBin: string;
  projectsDir: string;
  user(): { name: string; home: string };
}

export type LoginState = "angemeldet" | "nicht angemeldet" | "nicht prüfbar" | "nicht installiert";

export interface HostInfo {
  tmux: { installed: boolean; version?: string; path?: string };
  claude: { installed: boolean; version?: string; path: string };
  login: { state: LoginState; expiresAt?: string; expired?: boolean; hint?: string; hintCode?: string };
  user: { name: string; home: string; projectsDir: string; projectsDirExists: boolean };
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findInPath(name: string, envPath = process.env.PATH ?? ""): string | undefined {
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

// Nur das Nötigste an Umgebung: Claude liest sein Login aus dem Home bzw. CLAUDE_CONFIG_DIR.
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "USER", "LANG", "LC_ALL", "CLAUDE_CONFIG_DIR"]) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  return env;
}

export function realHostDeps(cfg: { claudeBin: string; projectsDir: string }): HostDeps {
  return {
    run: (file, args, opts) =>
      execFileAsync(file, args, { timeout: opts.timeout, env: childEnv(), maxBuffer: 64 * 1024 }),
    findExecutable: (name) => findInPath(name),
    // Bei jedem Zugriff lesen: Pfade lassen sich in der App ändern (siehe localHost.ts).
    get claudeBin() {
      return cfg.claudeBin;
    },
    get projectsDir() {
      return cfg.projectsDir;
    },
    user: () => {
      const u = userInfo();
      return { name: u.username, home: u.homedir };
    },
  };
}

const firstLine = (s: string) => s.split(/\r?\n/, 1)[0]!.trim().slice(0, 100);

async function version(deps: HostDeps, file: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await deps.run(file, args, { timeout: VERSION_TIMEOUT_MS });
    return firstLine(stdout) || undefined;
  } catch {
    return undefined;
  }
}

// Fragt `claude auth status --json` ab. Übernommen werden nur `loggedIn` und `loginExpiresAt`,
// alles andere aus der Antwort (E-Mail, Organisation usw.) wird sofort verworfen.
async function loginStatus(deps: HostDeps): Promise<HostInfo["login"]> {
  let stdout = "";
  try {
    ({ stdout } = await deps.run(deps.claudeBin, ["auth", "status", "--json"], {
      timeout: LOGIN_TIMEOUT_MS,
    }));
  } catch (err) {
    // Bei "nicht angemeldet" kann Claude mit Exit-Code != 0 enden, die Antwort steht trotzdem in stdout.
    const e = err as { stdout?: unknown; killed?: boolean; signal?: string | null };
    if (typeof e.stdout === "string") stdout = e.stdout;
    if (!stdout.trim()) {
      // hint ist englischer Text, hintCode wählt im Frontend die Übersetzung (host.hint.<hintCode>).
      return e.killed || e.signal
        ? { state: "nicht prüfbar", hintCode: "queryTimeout", hint: "Timeout while querying." }
        : { state: "nicht prüfbar", hintCode: "queryFailed", hint: "The query failed." };
    }
  }

  return parseLogin(stdout);
}

// Wertet die Antwort von `claude auth status --json` aus (lokal und per SSH). Übernommen werden nur
// `loggedIn` und `loginExpiresAt`, nichts anderes wird weitergegeben oder geloggt.
export function parseLogin(stdout: string): HostInfo["login"] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { state: "nicht prüfbar", hintCode: "claudeUnexpected", hint: "Unexpected response from Claude." };
  }
  const obj = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  if (typeof obj.loggedIn !== "boolean") {
    return { state: "nicht prüfbar", hintCode: "claudeUnexpected", hint: "Unexpected response from Claude." };
  }
  if (!obj.loggedIn) return { state: "nicht angemeldet" };

  const login: HostInfo["login"] = { state: "angemeldet" };
  if (typeof obj.loginExpiresAt === "string") {
    const t = Date.parse(obj.loginExpiresAt);
    if (!Number.isNaN(t)) {
      login.expiresAt = new Date(t).toISOString();
      login.expired = t <= Date.now();
    }
  }
  return login;
}

export async function collectHostInfo(deps: HostDeps): Promise<HostInfo> {
  const tmuxPath = deps.findExecutable("tmux");
  const claudeInstalled = isExecutable(deps.claudeBin);

  const [tmuxVersion, claudeVersion, login] = await Promise.all([
    tmuxPath ? version(deps, tmuxPath, ["-V"]) : Promise.resolve(undefined),
    claudeInstalled ? version(deps, deps.claudeBin, ["--version"]) : Promise.resolve(undefined),
    claudeInstalled
      ? loginStatus(deps)
      : Promise.resolve<HostInfo["login"]>({ state: "nicht installiert" }),
  ]);

  const u = deps.user();
  return {
    tmux: { installed: !!tmuxPath, ...(tmuxVersion ? { version: tmuxVersion } : {}), ...(tmuxPath ? { path: tmuxPath } : {}) },
    claude: { installed: claudeInstalled, ...(claudeVersion ? { version: claudeVersion } : {}), path: deps.claudeBin },
    login,
    user: { name: u.name, home: u.home, projectsDir: deps.projectsDir, projectsDirExists: existsSync(deps.projectsDir) },
  };
}

export function registerHost(app: FastifyInstance, deps: HostDeps): void {
  // Kurz zwischenspeichern und gleichzeitige Anfragen teilen sich eine Abfrage,
  // damit häufiges Klicken nicht beliebig viele Prozesse startet.
  let cache: { at: number; value: Promise<HostInfo> } | undefined;

  app.get("/api/host", async (_req, reply) => {
    const now = Date.now();
    if (!cache || now - cache.at > CACHE_MS) {
      const value = collectHostInfo(deps);
      cache = { at: now, value };
      value.catch(() => {
        if (cache?.value === value) cache = undefined;
      });
    }
    return reply.header("cache-control", "no-store").send(await cache.value);
  });
}
