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
  return { name, size: buf.length, open: () => Readable.from(buf.length ? [buf] : []) };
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
  const items = [file("a.txt", "hallo"), file("b/Übung ä.txt", "ünï"), file("b/null", ""), { name: "leer", dir: true } as const];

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
    const [entry] = readZip(await collect(zipStream([{ name: "gross", size: big.length, open: async () => Readable.from(chunks) }])));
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

  const failure = (list: Iterable<ZipItem> | AsyncIterable<ZipItem>) =>
    collect(zipStream(list)).then(
      () => "kein Fehler",
      (e) => (e instanceof FilesError ? e.code : String(e)),
    );

  it("bricht ab, wenn die Größe nicht zum Inhalt passt", async () => {
    for (const size of [4, 6]) {
      expect(await failure([{ name: "a", size, open: () => Readable.from([Buffer.from("hallo")]) }])).toBe("ioError");
    }
  });

  it("lehnt zu große Dateien und Summen ab, ohne sie zu öffnen", async () => {
    const open = vi.fn(() => Readable.from([]));
    expect(await failure([{ name: "a", size: ARCHIVE_LIMITS.maxBytes + 1, open }])).toBe("tooLarge");
    expect(await failure([file("a", "x"), { name: "b", size: ARCHIVE_LIMITS.maxBytes, open }])).toBe("tooLarge");
    expect(open).not.toHaveBeenCalled();
  });

  it("gibt Fehler der Liste und der Quelle weiter", async () => {
    const broken = async function* (): AsyncGenerator<ZipItem> {
      throw new FilesError("notFound", "x");
    };
    expect(await failure(broken())).toBe("notFound");
    expect(await failure([{ name: "a", size: 1, open: () => new Readable({ read() { this.destroy(new FilesError("hostUnreachable", "x")); } }) }])).toBe("hostUnreachable");
  });

  it("zerstört beim Abbruch die gerade gelesene Quelle, auch wenn diese hängt", async () => {
    const source = new PassThrough();
    const zip = zipStream([{ name: "a", size: 10, open: () => source }]);
    zip.resume();
    await vi.waitFor(() => expect(source.listenerCount("readable")).toBeGreaterThan(0));
    const closed = new Promise((resolve) => zip.once("close", resolve));
    zip.destroy();
    await closed;
    expect(source.destroyed).toBe(true);
  });
});
