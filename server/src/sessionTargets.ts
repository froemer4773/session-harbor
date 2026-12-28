import type { FastifyBaseLogger } from "fastify";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { FilesError } from "./filesPath.js";
import { localFiles } from "./localFiles.js";
import { remoteFiles } from "./remoteFiles.js";
import { DEFAULT_CLAUDE_PATH, DEFAULT_PROJECTS_DIR, expandHome, shq, type RunResult, type SshProc } from "./ssh.js";
import { TmuxDuplicateError, type TmuxDriver } from "./tmux.js";
import { trustFolder } from "./trust.js";

// Ein „Session-Ziel“ kapselt alles, was von dem Host abhängt, auf dem eine tmux-Session läuft: tmux-Zugriff,
// Projektordner anlegen, Pfad von Claude und der Befehl für das Web-Terminal. Lokal (dieser Pi) wie bisher,
// bei Fremdhosts alles per SSH.
export interface AttachCommand {
  file: string;
  args: string[];
}

export interface FileEntry {
  name: string;
  type: "file" | "dir" | "link" | "other";
  size: number;
  /** Änderungszeit in Millisekunden seit 1970. */
  mtime: number;
}

export interface FileListing {
  /** Ordner zuerst, dann nach Name. */
  entries: FileEntry[];
  /** Einträge, die sich nicht ansprechen lassen (z. B. Zeilenumbruch im Namen). */
  skipped: number;
}

export interface ArchiveLimits {
  maxFiles: number;
  maxBytes: number;
}

export const ARCHIVE_LIMITS: ArchiveLimits = { maxFiles: 5000, maxBytes: 2 * 1024 ** 3 };

// Dateien im Projektordner einer Session. Pfade sind geprüfte Teile relativ zur Wurzel (`parseRel`), `[]` ist die
// Wurzel. Fehler kommen immer als `FilesError`.
export interface SessionFiles {
  list(rel: string[]): Promise<FileListing>;
  stat(rel: string[]): Promise<FileEntry>;
  /** Der Aufrufer muss den Strom zu Ende lesen oder zerstören. */
  read(rel: string[]): Promise<{ size: number; stream: Readable }>;
  /** Schreibt über eine Teildatei; `stream` wird bei einem Fehler nicht zerstört, das macht der Aufrufer. */
  write(rel: string[], stream: Readable, opts: { overwrite: boolean; maxBytes: number }): Promise<{ size: number }>;
  mkdir(rel: string[]): Promise<void>;
  /** Umbenennen oder Verschieben, nie überschreibend. */
  rename(from: string[], to: string[]): Promise<void>;
  /** Löscht endgültig, Ordner mit Inhalt; bei einem Symlink nur den Link. */
  remove(rel: string[]): Promise<void>;
  /**
   * Löscht mehrere Pfade der Reihe nach (wie `remove` je Pfad). Vorher werden alle Pfade geprüft (Wurzel, Namen); der erste
   * Fehler beendet den Vorgang, schon Gelöschtes bleibt gelöscht. `onRemoved` wird je gelöschtem Pfad aufgerufen. Auf Fremdhosts
   * ein einziger ssh-Aufruf statt einer je Pfad.
   */
  removeMany(rels: string[][], onRemoved?: (rel: string[]) => void): Promise<void>;
  /**
   * ZIP der Auswahl (Ordner mit Inhalt, ohne Symlinks). Fehlendes (`notFound`) und überschrittene Grenzen (`tooLarge`)
   * meldet der Strom als Fehler vor dem ersten Byte. Danach dürfen sich Dateien ändern. Lokal: Gepackt wird der Stand beim
   * Öffnen, Gelöschtes entfällt; `tooLarge` kommt nur noch, wenn die Summe durch Wachstum über die Grenze steigt. Auf Fremdhosts
   * bricht der Strom bei jeder Änderung nach der Liste ab (gelöscht, nicht mehr lesbar, andere Größe, ersetzt), mit `ioError`
   * bzw. `hostUnreachable`; ein Download lässt sich wiederholen.
   * Der Aufrufer muss den Strom zu Ende lesen oder zerstören.
   */
  archive(rels: string[][], limits?: ArchiveLimits): Readable;
}

export interface SessionTarget {
  tmux: TmuxDriver;
  claudeBin(): Promise<string>;
  /** Gibt es den Projektordner schon? (Ändert nichts.) */
  folderExists(folder: string): Promise<boolean>;
  /** Legt den Projektordner an und gibt seinen absoluten Pfad zurück. `trust`: nur lokal, siehe trust.ts. */
  prepareFolder(folder: string, trust: boolean, log: FastifyBaseLogger): Promise<string>;
  /** Befehl für das Web-Terminal (`tmux attach`). */
  attach(name: string): Promise<AttachCommand>;
  /** Dateien im Projektordner; ohne Zustand, ein Aufruf je Anfrage. */
  files(folder: string): SessionFiles;
  /** Dateien ab `/` mit den Rechten des Benutzers (Explorer der Host-Shell). */
  rootFiles(): SessionFiles;
  /** Home-Ordner des Benutzers auf dem Host (absolut). */
  home(): Promise<string>;
}

// Host 0 ist dieser Pi, alle anderen Zahlen sind hosts.id.
export const LOCAL_HOST_NUM = 0;
export type TargetResolver = (hostId: number) => SessionTarget | undefined;

/** Was einer Session auf dem Host im Weg steht: Code für die Übersetzung, englischer Text als Rückfall. */
export type RequirementProblem = { code: string; message: string; params?: Record<string, string | number> };

// Alles, was die Session-Logik von Fremdhosts braucht.
export interface RemoteSupport {
  resolve: TargetResolver;
  /** Meldet, was auf dem Host fehlt (tmux, Claude Code, Erreichbarkeit); undefined = bereit. */
  requirements(hostId: number): Promise<RequirementProblem | undefined>;
  /** Wird aufgerufen, wenn ein Host geändert wurde: Zwischenspeicher der Anzeige leeren. */
  onHostChanged(listener: (hostId: number) => void): void;
}

export interface LocalTargetConfig {
  tmux: TmuxDriver;
  projectsDir: string;
  claudeBin: string;
  claudeConfigFile: string;
}

export function localTarget(cfg: LocalTargetConfig): SessionTarget {
  return {
    tmux: cfg.tmux,
    claudeBin: async () => cfg.claudeBin,
    folderExists: async (folder) => existsSync(path.join(cfg.projectsDir, folder)),
    async prepareFolder(folder, trust, log) {
      const cwd = path.join(cfg.projectsDir, folder);
      const fresh = !existsSync(cwd);
      mkdirSync(cwd, { recursive: true });
      if (trust && fresh) {
        try {
          trustFolder(cfg.claudeConfigFile, cwd);
        } catch (err) {
          // Nicht schlimm: Claude Code fragt dann beim Start selbst nach dem Vertrauen.
          log.warn({ err, cwd }, "Ordner konnte nicht als vertraut eingetragen werden");
        }
      }
      return cwd;
    },
    attach: async (name) => ({ file: "tmux", args: ["-u", "attach-session", "-t", `=${name}`, ";", "set-option", "mouse", "on"] }),
    files: (folder) => localFiles(path.join(cfg.projectsDir, folder)),
    rootFiles: () => localFiles("/"),
    home: async () => homedir(),
  };
}

export { shq };

const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 200) ?? "";

// tmux auf dem Fremdhost, aufgerufen über einen Befehl, der per SSH ausgeführt wird (`exec`).
export function sshTmuxDriver(exec: (command: string) => Promise<RunResult>): TmuxDriver {
  const fail = (what: string, r: RunResult) => {
    if (r.code === null) return new Error(`${what}: timeout`);
    return new Error(`${what}: ${firstLine(r.stderr) || `exit code ${r.code}`}`);
  };
  return {
    async listNames() {
      const r = await exec("tmux list-sessions -F '#{session_name}'");
      if (r.code === 0) return new Set(r.stdout.split("\n").map((l) => l.trim()).filter(Boolean));
      // Wie lokal: Exit-Code 1 heißt, es läuft kein tmux-Server, also gibt es keine Sessions.
      if (r.code === 1) return new Set<string>();
      throw fail("tmux on the host", r);
    },
    async start(name, cwd, argv) {
      const r = await exec(`tmux new-session -d -s ${shq(name)} -c ${shq(cwd)} ${argv.map(shq).join(" ")}`);
      if (r.code === 0) return;
      if (r.stderr.includes("duplicate session")) throw new TmuxDuplicateError(name);
      throw fail("could not start the Claude Code session", r);
    },
    async kill(name) {
      const r = await exec(`tmux kill-session -t ${shq(`=${name}`)}`);
      if (r.code !== 0) throw fail("could not stop the Claude Code session", r);
    },
  };
}

// Ziel auf einem Fremdhost. `exec` führt einen Befehl per SSH aus, `attachArgs` liefert den ssh-Aufruf mit Terminal.
export function remoteTarget(deps: {
  exec: (command: string) => Promise<RunResult>;
  /** Startet einen Befehl mit Strömen (Dateien lesen und schreiben). */
  spawn: (command: string) => SshProc;
  attachArgs: (command: string) => Promise<AttachCommand>;
  /** Projektordner und Claude-Pfad des Hosts („~/“ = Home des Hosts). Vorgaben, wenn nicht gesetzt. */
  projectsDir?: string;
  claudePath?: string;
}): SessionTarget {
  const projectsDir = deps.projectsDir ?? DEFAULT_PROJECTS_DIR;
  const claudePath = deps.claudePath ?? DEFAULT_CLAUDE_PATH;
  const folderPath = async (folder: string) => `${expandHome(projectsDir, await getHome())}/${folder}`;
  let home: Promise<string> | undefined;
  const getHome = () =>
    (home ??= deps.exec('printf %s "$HOME"').then((r) => {
      const h = r.stdout.trim();
      // 255: ssh selbst ist gescheitert (Host nicht erreichbar); die Dateischicht meldet das als 502.
      if (r.code === 255) throw new FilesError("hostUnreachable", "could not determine the host's home folder");
      if (r.code !== 0 || !/^\/[^\0\n]*$/.test(h)) throw new Error("could not determine the host's home folder");
      return h;
    })).catch((err) => {
      home = undefined;
      throw err;
    });

  return {
    tmux: sshTmuxDriver(deps.exec),
    claudeBin: async () => expandHome(claudePath, await getHome()),
    async folderExists(folder) {
      const r = await deps.exec(`test -d ${shq(await folderPath(folder))}`);
      if (r.code === 0) return true;
      if (r.code === 1) return false;
      throw new Error(`could not check the folder: ${firstLine(r.stderr) || `exit code ${r.code}`}`);
    },
    async prepareFolder(folder) {
      const cwd = await folderPath(folder);
      const r = await deps.exec(`mkdir -p -- ${shq(cwd)}`);
      if (r.code !== 0) throw new Error(`could not create the project folder: ${firstLine(r.stderr)}`);
      return cwd;
    },
    attach: (name) => deps.attachArgs(`tmux -u attach-session -t ${shq(`=${name}`)} \\; set-option mouse on`),
    files: (folder) => remoteFiles({ exec: deps.exec, spawn: deps.spawn, root: () => folderPath(folder) }),
    rootFiles: () => remoteFiles({ exec: deps.exec, spawn: deps.spawn, root: async () => "/" }),
    home: getHome,
  };
}
