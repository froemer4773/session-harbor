import { PassThrough, Readable } from "node:stream";
import { expect, it } from "vitest";
import { FilesError } from "./filesPath.js";
import { remoteFiles } from "./remoteFiles.js";
import type { SshProc } from "./ssh.js";

// Antworten eines Fremdhosts auf das LIST-Skript (NUL-getrennt, je Eintrag: Art, Größe, Zeit, Name) mit einer Attrappe,
// nie mit echtem ssh. Geprüft werden die Grenzen für Zahl und Länge der Felder.

const CHUNK = 64 * 1024;

function chunked(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < buf.length; i += CHUNK) out.push(buf.subarray(i, i + CHUNK));
  return out;
}

function fakeProc(buf: Buffer): { proc: SshProc; killed: () => number } {
  let kills = 0;
  const proc: SshProc = {
    stdin: new PassThrough(),
    stdout: Readable.from(chunked(buf)),
    stderr: Promise.resolve(""),
    exit: Promise.resolve(0),
    kill: () => void kills++,
  };
  return { proc, killed: () => kills };
}

function listing(buf: Buffer) {
  const fp = fakeProc(buf);
  const files = remoteFiles({
    exec: async () => ({ stdout: "", stderr: "", code: 0 }),
    spawn: () => fp.proc,
    root: async () => "/r",
    idleMs: 20_000,
  });
  return { files, ...fp };
}

const entries = (n: number, name = (i: number) => `n${i}`) =>
  Buffer.concat(Array.from({ length: n }, (_, i) => Buffer.from(`f\0${i}\0 1700000000.0\0${name(i)}\0`)));

const code = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => (e instanceof FilesError ? e.code : String(e))));

it("4 MiB NUL-Bytes (Millionen leerer Felder): tooManyEntries, der Prozess wird beendet, schnell", async () => {
  const l = listing(Buffer.alloc(4 * 1024 * 1024));
  const t0 = Date.now();
  expect(await code(l.files.list([]))).toBe("tooManyEntries");
  expect(l.killed()).toBeGreaterThan(0);
  expect(Date.now() - t0).toBeLessThan(2000);
});

it("100 001 Einträge: tooManyEntries", async () => {
  const l = listing(entries(100_001));
  expect(await code(l.files.list([]))).toBe("tooManyEntries");
  expect(l.killed()).toBeGreaterThan(0);
});

it("genau 100 000 Einträge werden aufgelistet, und der Event-Loop bleibt dabei frei", async () => {
  const l = listing(entries(100_000));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 2);
  const t0 = Date.now();
  const res = await l.files.list([]);
  clearInterval(timer);
  expect(res.entries.length).toBe(100_000);
  expect(Date.now() - t0).toBeLessThan(5000);
  expect(ticks).toBeGreaterThanOrEqual(2);
}, 20_000);

it("ein Feld über 8 KiB: tooManyEntries", async () => {
  const l = listing(entries(1, () => "x".repeat(8 * 1024 + 1)));
  expect(await code(l.files.list([]))).toBe("tooManyEntries");
});

it("Namen mit Umlauten und ungültigem UTF-8 zählen als Einträge, nichts bricht ab", async () => {
  const bad = Buffer.concat([Buffer.from("f\0" + "0\0 1.0\0"), Buffer.from([0xff, 0xfe, 0x00]), Buffer.from("f\0" + "0\0 1.0\0ä ö\0")]);
  const res = await listing(bad).files.list([]);
  expect(res.entries.map((e) => e.name)).toEqual(["ä ö"]);
  expect(res.skipped).toBe(1);
});
