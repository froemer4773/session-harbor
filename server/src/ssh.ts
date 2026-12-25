import { execFile, spawn as spawnProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough, Writable, pipeline, type Readable } from "node:stream";

// ---------------------------------------------------------------------------------------------
// Eingaben prüfen. Die Prüfung schützt vor Optionen im Argument (z. B. „-oProxyCommand=…“); `--` ist nur
// eine zweite Absicherung.

export const HOST_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
export const SSH_USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

export const DEFAULT_PROJECTS_DIR = "~/tmux_projects";
export const DEFAULT_CLAUDE_PATH = "~/.local/bin/claude";

// Pfad auf einem Fremdhost: absolut oder mit „~/“ am Anfang, nur einfache Zeichen, keine „.“/„..“-Teile, kein
// Schrägstrich am Ende. „~/“ wird erst auf dem Host aufgelöst (innerhalb einfacher Anführungszeichen tut das keine Shell).
export function isValidHostPath(p: string): boolean {
  if (p.length > 200 || !/^(?:~\/|\/)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(p)) return false;
  return p.split("/").every((seg) => seg !== "." && seg !== "..");
}

// „~/abc“ → HOME/abc; alles andere bleibt.
export const expandHome = (p: string, home: string) => (p.startsWith("~/") ? `${home}/${p.slice(2)}` : p);
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const ADDRESS_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);

// IPv4 oder DNS-Name. IPv6 wird bewusst noch nicht angenommen (Doppelpunkte würden die Schreibweise der
// known_hosts-Einträge ändern).
export function isValidAddress(a: unknown): a is string {
  return typeof a === "string" && a.length <= 253 && ADDRESS_RE.test(a);
}
export const isValidPort = (p: unknown): p is number => Number.isInteger(p) && (p as number) >= 1 && (p as number) <= 65535;

// ---------------------------------------------------------------------------------------------
// Argumente für `ssh`. Reine Funktion, damit sich die Sicherheitsoptionen ohne echtes ssh testen lassen.

export interface SshTarget {
  address: string;
  port: number;
  username: string;
}

export function sshArgs(opts: {
  target: SshTarget;
  keyFile: string;
  knownHostsFile: string;
  tty?: boolean; // interaktive Shell: -tt und Verbindung am Leben halten
  command?: string[];
}): string[] {
  const { target } = opts;
  if (!isValidAddress(target.address) || !isValidPort(target.port) || !SSH_USER_RE.test(target.username)) {
    throw new Error("Ungültige SSH-Angaben");
  }
  const o = (s: string) => ["-o", s];
  return [
    "-F", "/dev/null", // keine ~/.ssh/config des App-Benutzers
    "-i", opts.keyFile,
    ...o("IdentitiesOnly=yes"),
    ...o("IdentityAgent=none"),
    ...o(`UserKnownHostsFile=${opts.knownHostsFile}`),
    ...o("GlobalKnownHostsFile=/dev/null"),
    ...o("StrictHostKeyChecking=yes"),
    ...o("BatchMode=yes"), // keine Passwortabfrage von ssh selbst; sudo auf dem Host funktioniert weiter
    ...o("PreferredAuthentications=publickey"),
    ...o("ConnectTimeout=5"),
    ...o("ControlPath=none"),
    ...o("ForwardAgent=no"),
    ...o("ForwardX11=no"),
    ...(opts.tty ? [...o("ServerAliveInterval=30"), ...o("ServerAliveCountMax=3"), "-tt"] : []),
    "-p", String(target.port),
    "-l", target.username,
    "--",
    target.address,
    ...(opts.command ?? []),
  ];
}

// Setzt einen Wert in einfache Anführungszeichen für die Shell des Fremdhosts. Die Bausteine sind schon streng
// geprüft (Namen, Ordner); das Anführen ist die zweite Absicherung, auch gegen zsh („=name“ würde dort expandiert).
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------------------------------------------------------------------------------------------
// Host-Schlüssel (Fingerabdruck)

export interface HostKey {
  type: string;
  fingerprint: string; // SHA256:… wie bei ssh-keygen -l
  line: string; // known_hosts-Zeile
}

const KEY_TYPES = new Set(["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "ssh-rsa"]);

export function fingerprintOf(base64Blob: string): string {
  return "SHA256:" + createHash("sha256").update(Buffer.from(base64Blob, "base64")).digest("base64").replace(/=+$/, "");
}

// Liest die Ausgabe von ssh-keyscan (nur stdout, Kommentarzeilen mit # werden übersprungen).
export function parseKeyscan(stdout: string): HostKey[] {
  const keys: HostKey[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [spec, type, blob] = line.split(/\s+/);
    if (!spec || !type || !blob || !KEY_TYPES.has(type) || !/^[A-Za-z0-9+/=]+$/.test(blob)) continue;
    keys.push({ type, fingerprint: fingerprintOf(blob), line: `${spec} ${type} ${blob}` });
  }
  return keys;
}

// ---------------------------------------------------------------------------------------------
// Austauschbare Abhängigkeiten (in Tests Attrappen, nie echtes ssh)

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null; // null bei Zeitüberschreitung
}

/** Ein laufender ssh-Prozess mit Strömen (für große Dateien, die nicht in den Speicher passen). */
export interface SshProc {
  stdin: Writable;
  stdout: Readable;
  /** Die ersten 4 KB von stderr; erfüllt, wenn der Prozess zu Ende ist. */
  stderr: Promise<string>;
  /** Exit-Code; null, wenn der Prozess beendet wurde (kill oder Leerlauf), 255 bei ssh-Fehlern (auch: ssh fehlt). */
  exit: Promise<number | null>;
  kill(): void;
}

export interface SshDeps {
  /** Schlüsselpaar der App; wird beim ersten Aufruf erzeugt. */
  ensureKey(): Promise<{ keyFile: string; publicKey: string }>;
  /** Holt die Host-Schlüssel per ssh-keyscan. */
  scanHostKeys(address: string, port: number): Promise<HostKey[]>;
  /** Startet ssh und schreibt `input` auf stdin. */
  run(args: string[], opts: { input?: string; timeout: number }): Promise<RunResult>;
  /** Startet ssh mit Strömen. `timeout`: Leerlauf in ms ohne Fluss auf stdin oder stdout, danach `kill()`. */
  spawn(args: string[], opts: { timeout: number }): SshProc;
  /** Schreibt die known_hosts-Datei eines Hosts und gibt den Pfad zurück. */
  writeKnownHosts(hostId: number, content: string): string;
  removeKnownHosts(hostId: number): void;
}

// Nur das Nötigste an Umgebung; LC_ALL=C, damit sich Fehlermeldungen von ssh zuverlässig erkennen lassen.
const sshEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, LC_ALL: "C" });

function execFileResult(file: string, args: string[], opts: { input?: string; timeout: number }): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { timeout: opts.timeout, env: sshEnv(), maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        const code = !e ? 0 : e.killed ? null : typeof e.code === "number" ? e.code : 255;
        resolve({ stdout: String(stdout), stderr: String(stderr), code });
      },
    );
    child.stdin?.on("error", () => {}); // Prozess früh beendet (EPIPE): das Ergebnis kommt über den Callback
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

/**
 * Startet `file` mit Strömen. Jeder Fluss auf stdout oder stdin setzt die Leerlaufuhr zurück; läuft sie ab, wird der
 * Prozess beendet. Von ssh und (in Tests) von einer lokalen Shell genutzt.
 */
export function spawnWithIdleLimit(file: string, args: string[], opts: { timeout: number; env?: NodeJS.ProcessEnv; cwd?: string }): SshProc {
  const child = spawnProcess(file, args, { env: opts.env ?? sshEnv(), cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
  let timer: NodeJS.Timeout | undefined;
  let finished = false;
  const touch = () => {
    clearTimeout(timer);
    if (!finished) timer = setTimeout(kill, opts.timeout); // nach dem Prozessende keine neue Uhr
  };
  const kill = () => {
    finished = true;
    clearTimeout(timer);
    child.kill();
    child.stdout.destroy();
    child.stdin.destroy();
  };
  touch();
  child.stdout.on("data", touch);
  child.stdin.on("error", () => {}); // Prozess früh beendet (EPIPE): das Ergebnis kommt über `exit`
  const stdin = new Writable({
    write(chunk, _enc, cb) {
      touch();
      child.stdin.write(chunk, (err) => {
        touch();
        cb(err ?? undefined);
      });
    },
    final(cb) {
      child.stdin.end(() => cb());
    },
    destroy(err, cb) {
      child.stdin.destroy();
      cb(err);
    },
  });
  stdin.on("error", () => {}); // Fehler beim Schreiben (EPIPE) meldet der Rückruf von write, nicht ein Ereignis
  child.stdout.on("error", () => {});
  const exit = new Promise<number | null>((resolve) => {
    child.once("error", () => {
      finished = true;
      clearTimeout(timer);
      resolve(255); // ssh nicht startbar
    });
    child.once("exit", (code) => {
      finished = true;
      clearTimeout(timer);
      resolve(code);
    });
  });
  const stderr = new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    child.stderr.on("data", (c: Buffer) => {
      if (size < 4096) chunks.push(c.subarray(0, 4096 - size));
      size += c.length;
    });
    const done = () => resolve(Buffer.concat(chunks).toString("utf8"));
    child.stderr.once("close", done);
    child.once("error", done);
  });
  return { stdin, stdout: child.stdout, stderr, exit, kill };
}

/** Wie `spawn`, aber die Argumente liegen erst später vor (z. B. nach dem Erzeugen des Schlüssels). */
export function lazySshProc(make: () => Promise<SshProc>): SshProc {
  const procP = make();
  let killed = false;
  procP.then((p) => killed && p.kill(), () => {});
  const stdout = new PassThrough();
  // pipeline statt pipe: Wird die Quelle zerstört (Leerlauf-Abbruch), endet auch der äußere Strom mit einem Fehler.
  procP.then(
    (p) => {
      p.stdin.on("error", () => {});
      pipeline(p.stdout, stdout, () => {});
    },
    () => stdout.end(),
  );
  const stdin = new Writable({
    write(chunk, _enc, cb) {
      procP.then((p) => p.stdin.write(chunk, (err) => cb(err ?? undefined)), () => cb(new Error("ssh not started")));
    },
    final(cb) {
      procP.then((p) => p.stdin.end(() => cb()), () => cb());
    },
  });
  stdin.on("error", () => {}); // Fehler beim Schreiben meldet der Rückruf von write
  stdout.on("error", () => {}); // Abbruch der Quelle: der Verbraucher bemerkt es über das Ende des Stroms
  return {
    stdin,
    stdout,
    stderr: procP.then((p) => p.stderr, () => ""),
    exit: procP.then((p) => p.exit, () => 255),
    kill() {
      killed = true;
      procP.then((p) => p.kill(), () => {});
    },
  };
}

export function realSshDeps(dir: string): SshDeps {
  const keyFile = path.join(dir, "id_ed25519");
  let keyPromise: Promise<{ keyFile: string; publicKey: string }> | undefined;

  return {
    ensureKey() {
      // Ein gemeinsames Versprechen: parallele Anfragen erzeugen den Schlüssel nicht doppelt.
      keyPromise ??= (async () => {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (!existsSync(keyFile)) {
          // Ohne Passwortsatz (-N ""), nur erzeugen, wenn es noch keinen gibt (ssh-keygen würde sonst nachfragen).
          const r = await execFileResult("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "session-harbor", "-f", keyFile], { timeout: 15_000 });
          if (r.code !== 0) throw new Error("Der SSH-Schlüssel konnte nicht erzeugt werden (ist ssh-keygen installiert?).");
        }
        chmodSync(keyFile, 0o600);
        return { keyFile, publicKey: readFileSync(`${keyFile}.pub`, "utf8").trim() };
      })().catch((err) => {
        keyPromise = undefined;
        throw err;
      });
      return keyPromise;
    },
    async scanHostKeys(address, port) {
      if (!isValidAddress(address) || !isValidPort(port)) throw new Error("Ungültige Adresse");
      const r = await execFileResult("ssh-keyscan", ["-T", "5", "-p", String(port), "-t", "ed25519,ecdsa,rsa", "--", address], { timeout: 12_000 });
      return parseKeyscan(r.stdout);
    },
    run: (args, opts) => execFileResult("ssh", args, opts),
    spawn: (args, opts) => spawnWithIdleLimit("ssh", args, opts),
    writeKnownHosts(hostId, content) {
      const d = path.join(dir, "known_hosts");
      mkdirSync(d, { recursive: true, mode: 0o700 });
      const file = path.join(d, String(hostId));
      // Atomar ersetzen: ein gleichzeitig startendes ssh darf nie eine halb geschriebene Datei lesen
      // (sonst meldet es fälschlich „Host key verification failed“).
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, content.endsWith("\n") ? content : content + "\n", { mode: 0o600 });
      renameSync(tmp, file);
      return file;
    },
    removeKnownHosts(hostId) {
      rmSync(path.join(dir, "known_hosts", String(hostId)), { force: true });
    },
  };
}
