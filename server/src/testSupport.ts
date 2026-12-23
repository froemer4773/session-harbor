import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { crc32 } from "node:zlib";
import { TmuxDuplicateError, type TmuxDriver } from "./tmux.js";
import type { PtyProcess } from "./terminal.js";
import { execFile } from "node:child_process";
import { spawnWithIdleLimit, type HostKey, type RunResult, type SshDeps, type SshProc } from "./ssh.js";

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
