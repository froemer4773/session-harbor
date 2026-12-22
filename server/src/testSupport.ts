import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TmuxDuplicateError, type TmuxDriver } from "./tmux.js";
import type { PtyProcess } from "./terminal.js";
import type { HostKey, RunResult, SshDeps } from "./ssh.js";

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
  writeKnownHosts(id: number, content: string) {
    this.known.set(id, content);
    return `/data/ssh/known_hosts/${id}`;
  }
  removeKnownHosts(id: number) {
    this.known.delete(id);
  }
}
