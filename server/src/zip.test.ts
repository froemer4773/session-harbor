import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { FilesError } from "./filesPath.js";
import { ARCHIVE_LIMITS } from "./sessionTargets.js";
import { collect, readZip } from "./testSupport.js";
import { zipStream, type ZipItem } from "./zip.js";

const file = (name: string, content: string | Buffer): ZipItem => {
  const buf = Buffer.from(content);
  return { name, open: () => ({ size: buf.length, stream: Readable.from(buf.length ? [buf] : []) }) };
};

const hasUnzip = (() => {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("zipStream", () => {
  const items = [file("a.txt", "hallo"), file("b/Übung ä.txt", "ünï"), file("b/null", ""), { name: "leer", dir: true, mtime: Date.now() } as const];

  it("schreibt Dateien und Ordner; Namen in UTF-8, Reihenfolge wie übergeben", async () => {
    const entries = readZip(await collect(zipStream(items)));
    expect(entries.map((e) => [e.name, e.data.toString()])).toEqual([
      ["a.txt", "hallo"],
      ["b/Übung ä.txt", "ünï"],
      ["b/null", ""],
      ["leer/", ""],
    ]);
    for (const e of entries) expect(e.flags & 0x800, e.name).toBe(0x800);
    expect(entries.map((e) => (e.flags & 8) !== 0)).toEqual([true, true, true, false]);
  });

  it("ein leeres ZIP hat 22 Bytes", async () => {
    const zip = await collect(zipStream([]));
    expect(zip).toHaveLength(22);
    expect(readZip(zip)).toEqual([]);
  });

  it("rechnet die Prüfsumme über viele Teile richtig (3 MB Zufallsdaten)", async () => {
    const big = randomBytes(3 * 1024 * 1024);
    const chunks = Array.from({ length: 48 }, (_, i) => big.subarray(i * 65536, (i + 1) * 65536));
    const [entry] = readZip(await collect(zipStream([{ name: "gross", open: async () => ({ size: big.length, stream: Readable.from(chunks) }) }])));
    expect(entry!.data.equals(big)).toBe(true); // die CRC prüft readZip
  });

  it.skipIf(!hasUnzip)("besteht die Prüfung von unzip", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zip-"));
    try {
      const target = path.join(dir, "t.zip");
      writeFileSync(target, await collect(zipStream(items)));
      expect(execFileSync("unzip", ["-t", target], { encoding: "utf8" })).toContain("No errors detected");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("schreibt die Änderungszeit in Ortszeit, begrenzt auf den Bereich von DOS", async () => {
    const at = (...a: [number, number, number, number, number, number]) => new Date(...a).getTime();
    const times = [at(2024, 1, 29, 13, 45, 31), undefined, at(1975, 5, 1, 12, 0, 0), at(2107, 11, 31, 23, 59, 59), at(2150, 0, 1, 0, 0, 0), NaN];
    const entries = readZip(await collect(zipStream(times.map((mtime, i) => ({ name: `d${i}`, dir: true, mtime })))));
    const first = [0, (1 << 5) | 1]; // 1.1.1980 0:00
    const last = [(23 << 11) | (59 << 5) | 29, (127 << 9) | (12 << 5) | 31];
    expect(entries.map((e) => [e.time, e.date])).toEqual([
      [(13 << 11) | (45 << 5) | 15, (44 << 9) | (2 << 5) | 29],
      first,
      first,
      last,
      last,
      first,
    ]);
  });

  const failure = (list: Iterable<ZipItem> | AsyncIterable<ZipItem>, maxBytes?: number) =>
    collect(zipStream(list, maxBytes)).then(
      () => "kein Fehler",
      (e) => (e instanceof FilesError ? e.code : String(e)),
    );

  const sized = (name: string, size: number, content: string): ZipItem => ({
    name,
    open: () => ({ size, stream: Readable.from([Buffer.from(content)]) }),
  });

  it("packt die wirklich gelesenen Bytes, wenn eine Datei beim Lesen kürzer wird", async () => {
    const entries = readZip(await collect(zipStream([sized("a", 100, "kurz"), file("b", "danach")])));
    expect(entries.map((e) => [e.name, e.data.toString()])).toEqual([["a", "kurz"], ["b", "danach"]]);
  });

  it("überspringt Dateien, die es beim Öffnen nicht mehr gibt", async () => {
    const gone: ZipItem = { name: "weg", open: async () => undefined };
    const entries = readZip(await collect(zipStream([gone, file("a", "x"), gone, file("b", "y"), gone])));
    expect(entries.map((e) => e.name)).toEqual(["a", "b"]);
    expect(readZip(await collect(zipStream([gone])))).toEqual([]);
  });

  it("lehnt zu große Dateien und Summen ab, ohne sie zu lesen, und schließt die Quelle", async () => {
    for (const before of [[], [file("a", "x")]]) {
      const stream = new PassThrough();
      const size = ARCHIVE_LIMITS.maxBytes + 1 - before.length;
      expect(await failure([...before, { name: "b", open: () => ({ size, stream }) }])).toBe("tooLarge");
      expect(stream.destroyed).toBe(true);
    }
  });

  it("zählt für die Obergrenze die wirklich gelesenen Bytes", async () => {
    expect(await failure([sized("a", 4, "1"), file("b", "1234")], 5)).toBe("kein Fehler");
    expect(await failure([sized("a", 4, "12"), file("b", "1234")], 5)).toBe("tooLarge");
    expect(await failure([sized("a", 1, "123456")], 5)).toBe("tooLarge");
  });

  it("gibt Fehler der Liste und der Quelle weiter", async () => {
    const broken = async function* (): AsyncGenerator<ZipItem> {
      throw new FilesError("notFound", "x");
    };
    expect(await failure(broken())).toBe("notFound");
    expect(await failure([{ name: "a", open: () => Promise.reject(new FilesError("outsideRoot", "x")) }])).toBe("outsideRoot");
    const stream = new Readable({ read() { this.destroy(new FilesError("hostUnreachable", "x")); } });
    expect(await failure([{ name: "a", open: () => ({ size: 1, stream }) }])).toBe("hostUnreachable");
  });

  it("zerstört beim Abbruch die gerade gelesene Quelle, auch wenn diese hängt", async () => {
    const source = new PassThrough();
    const zip = zipStream([{ name: "a", open: () => ({ size: 10, stream: source }) }]);
    zip.resume();
    await vi.waitFor(() => expect(source.listenerCount("readable")).toBeGreaterThan(0));
    const closed = new Promise((resolve) => zip.once("close", resolve));
    zip.destroy();
    await closed;
    expect(source.destroyed).toBe(true);
  });
});
