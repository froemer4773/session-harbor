import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { crc32 } from "node:zlib";
import { TmuxDuplicateError, type TmuxDriver } from "./tmux.js";
import type { PtyProcess } from "./terminal.js";
import { execFile } from "node:child_process";
import { spawnWithIdleLimit, type HostKey, type RunResult, type SshDeps, type SshProc } from "./ssh.js";
import { DockerError, type DockerContainer, type DockerDriver, type DockerLow } from "./dockerDriver.js";

// tmux-Attrappe: merkt sich Sessions im Speicher und protokolliert die Aufrufe.
export class FakeTmux implements TmuxDriver {
  names = new Set<string>();
  starts: { name: string; cwd: string; argv: string[] }[] = [];
  killed: string[] = [];

  async listNames() {
    return new Set(this.names);
  }
  async start(name: string, cwd: string, argv: string[]) {
    if (this.names.has(name)) throw new TmuxDuplicateError(name);
    this.names.add(name);
    this.starts.push({ name, cwd, argv });
  }
  async kill(name: string) {
    this.names.delete(name);
    this.killed.push(name);
  }
}

export function tempProjectsDir(): string {
  return mkdtempSync(path.join(tmpdir(), "session-harbor-test-"));
}

// Legt eine Claude-Konfigurationsdatei mit dem angegebenen Inhalt in einem Wegwerf-Ordner an.
export function tempClaudeConfig(content: unknown = { numStartups: 7, projects: {} }): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "session-harbor-claude-")), ".claude.json");
  writeFileSync(file, JSON.stringify(content, null, 2));
  return file;
}

// Pty-Attrappe: merkt sich Eingaben und lässt Tests Ausgaben und Prozessende auslösen.
export class FakePty implements PtyProcess {
  written: string[] = [];
  sizes: { cols: number; rows: number }[] = [];
  killed = false;
  private dataCb?: (d: string) => void;
  private exitCb?: (e: { exitCode: number; signal?: number }) => void;
  constructor(
    public file: string,
    public args: string[],
    public size: { cols: number; rows: number },
  ) {}
  onData(cb: (d: string) => void) {
    this.dataCb = cb;
  }
  onExit(cb: (e: { exitCode: number; signal?: number }) => void) {
    this.exitCb = cb;
  }
  write(d: string) {
    this.written.push(d);
  }
  resize(cols: number, rows: number) {
    this.sizes.push({ cols, rows });
  }
  pause() {}
  resume() {}
  kill() {
    this.killed = true;
  }
  emit(d: string) {
    this.dataCb?.(d);
  }
  exit() {
    this.exitCb?.({ exitCode: 0 });
  }
}

// SSH-Attrappe: nie echtes ssh. Merkt sich Aufrufe; Ergebnis und Host-Schlüssel sind einstellbar.
export const FAKE_KEY_BLOB = "AAAAC3NzaC1lZDI1NTE5AAAAIM/MFXe4W9i4XCzM0ZG6Ys6hEN7RP8T1aEXB/q9uAcn9";
export const FAKE_FINGERPRINT = "SHA256:8m2nD0jV2h4eBWCdqSBh0QnyQbm6PNTWhH+vlda1bP4";

export class FakeSsh implements SshDeps {
  keys: HostKey[] = [{ type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT, line: `192.0.2.9 ssh-ed25519 ${FAKE_KEY_BLOB}` }];
  scans: [string, number][] = [];
  runs: { args: string[]; input?: string }[] = [];
  result: RunResult = { stdout: "", stderr: "", code: 0 };
  known = new Map<number, string>();
  async ensureKey() {
    return { keyFile: "/data/ssh/id_ed25519", publicKey: "ssh-ed25519 AAAAFAKEKEY session-harbor" };
  }
  async scanHostKeys(address: string, port: number) {
    this.scans.push([address, port]);
    return this.keys;
  }
  // Optional: eigene Antwort je Befehl (der Teil nach „-- ADRESSE“, z. B. „sh -s“ oder „tmux list-sessions …“).
  handler?: (command: string, input?: string) => RunResult;
  /** Verzögert jede Antwort (Test: langsamer Host). */
  delayMs = 0;
  async run(args: string[], opts: { input?: string; timeout: number }) {
    this.runs.push({ args, input: opts.input });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.handler) {
      const i = args.indexOf("--");
      return this.handler(args.slice(i + 2).join(" "), opts.input);
    }
    return this.result;
  }
  /** Wie `run` über `handler`/`result`, aber als Strom: die Eingabe auf stdin wird gesammelt und ignoriert. */
  spawn(args: string[]): SshProc {
    const i = args.indexOf("--");
    const r = this.handler ? this.handler(args.slice(i + 2).join(" ")) : this.result;
    return {
      stdin: new Writable({ write: (_c, _e, cb) => cb() }),
      stdout: Readable.from(r.stdout ? [Buffer.from(r.stdout)] : []),
      stderr: Promise.resolve(r.stderr),
      exit: Promise.resolve(r.code),
      kill() {},
    };
  }
  writeKnownHosts(id: number, content: string) {
    this.known.set(id, content);
    return `/data/ssh/known_hosts/${id}`;
  }
  removeKnownHosts(id: number) {
    this.known.delete(id);
  }
}

/**
 * ssh-Attrappe, die den Befehl (der Teil nach „-- ADRESSE“) lokal mit `sh -c` ausführt, ohne ssh. So laufen die
 * echten Skripte der Dateischicht gegen einen Wegwerf-Ordner. `env` ergänzt die Umgebung (z. B. ein vorgeschalteter PATH).
 */
export class ShSsh implements SshDeps {
  runs: string[] = [];
  constructor(private env: NodeJS.ProcessEnv = {}, private cwd?: string) {}
  private command(args: string[]) {
    const i = args.indexOf("--");
    return args.slice(i + 2).join(" ");
  }
  async ensureKey() {
    return { keyFile: "/nonexistent/key", publicKey: "" };
  }
  async scanHostKeys(): Promise<HostKey[]> {
    return [];
  }
  run(args: string[], opts: { input?: string; timeout: number }): Promise<RunResult> {
    const command = this.command(args);
    this.runs.push(command);
    return new Promise((resolve) => {
      const child = execFile("sh", ["-c", command], { timeout: opts.timeout, env: { ...process.env, ...this.env }, cwd: this.cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        resolve({ stdout: String(stdout), stderr: String(stderr), code: !e ? 0 : e.killed ? null : typeof e.code === "number" ? e.code : 255 });
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(opts.input ?? "");
    });
  }
  spawn(args: string[], opts: { timeout: number }): SshProc {
    const command = this.command(args);
    this.runs.push(command);
    return spawnWithIdleLimit("sh", ["-c", command], { timeout: opts.timeout, env: { ...process.env, ...this.env }, cwd: this.cwd });
  }
  writeKnownHosts() {
    return "/nonexistent/known_hosts";
  }
  removeKnownHosts() {}
}

/** Liest einen Strom ganz ein; ein Fehler des Stroms lehnt ab. */
export async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** Kleiner ZIP-Leser (nur „store“): prüft Ende, zentrales Verzeichnis, lokale Köpfe, Datenbeschreibung und CRC. */
export function readZip(zip: Buffer): { name: string; flags: number; time: number; date: number; data: Buffer }[] {
  const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`ZIP ungültig: ${what}`);
  };
  const end = zip.length - 22; // ohne Kommentar
  must(end >= 0 && zip.readUInt32LE(end) === 0x06054b50, "Endkennung");
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  must(zip.readUInt16LE(end + 8) === count, "Anzahl");
  must(start + zip.readUInt32LE(end + 12) === end, "Lage des Verzeichnisses");
  const entries = [];
  let pos = start;
  let expected = 0; // die Einträge liegen lückenlos hintereinander
  for (let i = 0; i < count; i++) {
    must(zip.readUInt32LE(pos) === 0x02014b50, "Kennung im Verzeichnis");
    const [flags, method] = [zip.readUInt16LE(pos + 8), zip.readUInt16LE(pos + 10)];
    const [crc, packed, size] = [zip.readUInt32LE(pos + 16), zip.readUInt32LE(pos + 20), zip.readUInt32LE(pos + 24)];
    const nameLength = zip.readUInt16LE(pos + 28);
    const offset = zip.readUInt32LE(pos + 42);
    const name = zip.subarray(pos + 46, pos + 46 + nameLength);
    must(method === 0 && packed === size, "Verfahren");
    must(offset === expected && zip.readUInt32LE(offset) === 0x04034b50, "lokaler Kopf");
    must(zip.readUInt16LE(offset + 6) === flags, "Bits im lokalen Kopf");
    const [time, date] = [zip.readUInt16LE(pos + 12), zip.readUInt16LE(pos + 14)];
    must(zip.readUInt16LE(offset + 10) === time && zip.readUInt16LE(offset + 12) === date, "Zeit im lokalen Kopf");
    must(zip.subarray(offset + 30, offset + 30 + zip.readUInt16LE(offset + 26)).equals(name), "Name im lokalen Kopf");
    const from = offset + 30 + nameLength;
    const data = zip.subarray(from, from + size);
    must(crc32(data) === crc, "CRC");
    expected = from + size;
    if (flags & 8) {
      must(zip.readUInt32LE(expected) === 0x08074b50 && zip.readUInt32LE(expected + 4) === crc, "Datenbeschreibung");
      must(zip.readUInt32LE(expected + 8) === size && zip.readUInt32LE(expected + 12) === size, "Größe in der Datenbeschreibung");
      expected += 16;
    }
    entries.push({ name: name.toString("utf8"), flags, time, date, data });
    pos += 46 + nameLength;
  }
  must(pos === end && expected === start, "Länge");
  return entries;
}

/**
 * Attrappe für `DockerLow` (Transport). `runs`/`spawns` zeichnen jeden Aufruf auf (`args`, `input` bzw. `stdin`,
 * `timeout`). Antworten: `handler(args, input)` oder sonst `result` (run) bzw. `spawnResult` (spawn).
 */
export class FakeDockerLow implements DockerLow {
  runs: { args: string[]; input?: string; timeout: number }[] = [];
  spawns: { args: string[]; stdin: string; timeout: number; mergeStderr: boolean }[] = [];
  result: RunResult = { stdout: "", stderr: "", code: 0 };
  spawnResult: RunResult = { stdout: "", stderr: "", code: 0 };
  handler?: (args: string[], input?: string) => RunResult;
  async run(args: string[], opts: { input?: string; timeout: number }) {
    this.runs.push({ args, input: opts.input, timeout: opts.timeout });
    return this.handler ? this.handler(args, opts.input) : this.result;
  }
  /** Optional: Strom und Ende selbst steuern (Test: Ausgabe kommt live, bevor der Prozess endet). */
  live?: { stdout: Readable; exit: Promise<number | null>; onKill?: () => void };
  spawn(args: string[], opts: { timeout: number; mergeStderr?: boolean }): SshProc {
    const live = this.live;
    const entry = { args, stdin: "", timeout: opts.timeout, mergeStderr: !!opts.mergeStderr };
    this.spawns.push(entry);
    const r = opts.mergeStderr ? { ...this.spawnResult, stdout: this.spawnResult.stdout + (this.spawnResult.stdout && this.spawnResult.stderr && !this.spawnResult.stdout.endsWith("\n") ? "\n" : "") + this.spawnResult.stderr, stderr: "" } : this.spawnResult;
    if (this.live) {
      return { stdin: new Writable({ write: (_c, _e, cb) => cb() }), stdout: this.live.stdout, stderr: Promise.resolve(""), exit: this.live.exit, kill: () => live?.onKill?.() };
    }
    return {
      stdin: new Writable({
        write(chunk, _e, cb) {
          entry.stdin += chunk.toString();
          cb();
        },
      }),
      stdout: Readable.from(r.stdout ? [Buffer.from(r.stdout)] : []),
      stderr: Promise.resolve(r.stderr),
      exit: Promise.resolve(r.code),
      kill() {},
    };
  }
}

/**
 * Gedächtnis-Attrappe für `DockerDriver`.
 * - `containers`: alle Container (fremde mit `seed({name, ...})` vorbereiten; `run` legt Name und Labels aus
 *   `--name`/`--label`, Ports aus `-p`, das Image aus dem letzten Argument an).
 * - `calls`: jeder Aufruf als `"<Methode>"` oder `"<Methode>:<erstes Argument>"`, z. B. `"nameTaken:sh-pi-os"`,
 *   `"pull:debian:12"`,
 *   `"build:sessionharbor/pi-os:latest"`, `"run"`, `"hostPorts:ID"`, `"exec:ID"`, `"stop:ID"`, `"remove:ID"`.
 * - `inputs`: jeder `exec` mit ID, Argumenten, Benutzer und stdin. `builds`: Tag und Dockerfile je `build`.
 * - `failAt`: lässt die genannte Methode mit `DockerError("docker.failed")` scheitern.
 * - `gate`: ein Promise; `pull`, `build` und `run` warten darauf (Test für gleichzeitige Aufgaben, Aufruf von `hold()`/`release()`).
 * - `images`: gebaute Tags; `removeImage` ist wahr, wenn der Tag dort stand.
 */
export class FakeDocker implements DockerDriver {
  containers: DockerContainer[] = [];
  calls: string[] = [];
  inputs: { id: string; argv: string[]; user?: string; input?: string }[] = [];
  builds: { tag: string; dockerfile: string }[] = [];
  images = new Set<string>();
  failAt?: "pull" | "build" | "run" | "exec" | "hostPorts";
  gate?: Promise<void>;
  private open?: () => void;
  private counter = 0;
  private ports = new Map<string, Map<number, number>>();

  /** Hält `pull`, `build` und `run` an, bis `release()` gerufen wird. */
  hold() {
    this.gate = new Promise<void>((r) => (this.open = r));
  }
  release() {
    this.open?.();
    this.gate = undefined;
  }
  /** Legt einen (fremden) Container an. */
  seed(c: Partial<DockerContainer> & { name: string }): DockerContainer {
    const full: DockerContainer = {
      id: this.nextId(), image: "img:1", state: "running", status: "Up 1 minute", ports: [], managed: false, ...c,
    };
    this.containers.push(full);
    return full;
  }
  private nextId() {
    return (++this.counter).toString(16).padStart(64, "0");
  }
  private fail(m: NonNullable<FakeDocker["failAt"]>) {
    if (this.failAt === m) throw new DockerError("docker.failed", `fake ${m} failed`);
  }
  private find(id: string) {
    const c = this.containers.find((x) => x.id === id || (id.length >= 12 && x.id.startsWith(id)));
    if (!c) throw new DockerError("docker.failed", "No such container");
    return c;
  }
  async list() {
    this.calls.push("list");
    return this.containers.map((c) => ({ ...c, ports: c.ports.map((p) => ({ ...p })) }));
  }
  async inspect(id: string) {
    this.calls.push(`inspect:${id}`);
    const c = this.containers.find((x) => x.id === id || (id.length >= 12 && x.id.startsWith(id)));
    if (!c) return undefined;
    return { id: c.id, managed: c.managed, ...(c.templateId ? { templateId: c.templateId } : {}), ...(c.jobId ? { jobId: c.jobId } : {}), image: c.image };
  }
  async nameTaken(name: string) {
    this.calls.push(`nameTaken:${name}`);
    return this.containers.some((c) => c.name === name);
  }
  async pull(image: string, onLine: (line: string) => void) {
    this.calls.push(`pull:${image}`);
    await this.gate;
    this.fail("pull");
    onLine(`fake pull of ${image}`);
  }
  async build(tag: string, dockerfile: string, onLine: (line: string) => void) {
    this.calls.push(`build:${tag}`);
    await this.gate;
    this.fail("build");
    this.builds.push({ tag, dockerfile });
    onLine(`Step 1/1 : fake build of ${tag}`);
    this.images.add(tag);
  }
  async run(args: string[]) {
    this.calls.push("run");
    await this.gate;
    this.fail("run");
    const val = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] !== undefined ? [args[i + 1]!] : []));
    const name = val("--name")[0] ?? `fake-${this.counter + 1}`;
    if (this.containers.some((c) => c.name === name)) throw new DockerError("docker.failed", "Conflict. The container name is already in use");
    const labels = new Map(val("--label").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)] as const));
    const id = this.nextId();
    const hostMap = new Map<number, number>();
    const ports: DockerContainer["ports"] = [];
    for (const spec of val("-p")) {
      const container = Number(spec.slice(spec.lastIndexOf(":") + 1));
      const local = spec.startsWith("127.0.0.1:");
      const host = 32768 + this.counter * 10 + hostMap.size;
      hostMap.set(container, host);
      ports.push({ container, host, proto: "tcp", bind: local ? "127.0.0.1" : "0.0.0.0" });
    }
    this.ports.set(id, hostMap);
    const templateId = labels.get("com.sessionharbor.template");
    this.containers.push({
      id, name, image: args[args.length - 1] ?? "", state: "running", status: "Up 1 second", ports,
      managed: labels.get("com.sessionharbor.managed") === "true", ...(templateId ? { templateId } : {}),
      ...(labels.get("com.sessionharbor.job") ? { jobId: labels.get("com.sessionharbor.job") } : {}),
    });
    return id;
  }
  async hostPorts(id: string) {
    this.calls.push(`hostPorts:${id}`);
    this.fail("hostPorts");
    const c = this.find(id);
    return new Map(this.ports.get(c.id) ?? c.ports.flatMap((p) => (p.host ? [[p.container, p.host] as [number, number]] : [])));
  }
  async exec(id: string, argv: string[], opts: { input?: string; user?: string } = {}) {
    this.calls.push(`exec:${id}`);
    this.fail("exec");
    this.find(id);
    this.inputs.push({ id, argv, user: opts.user, input: opts.input });
  }
  async stop(id: string) {
    this.calls.push(`stop:${id}`);
    this.find(id).state = "exited";
  }
  async restart(id: string) {
    this.calls.push(`restart:${id}`);
    this.find(id).state = "running";
  }
  async remove(id: string) {
    this.calls.push(`remove:${id}`);
    const c = this.find(id);
    this.containers = this.containers.filter((x) => x !== c);
  }
  async removeImage(tag: string) {
    this.calls.push(`removeImage:${tag}`);
    return this.images.delete(tag);
  }
}
