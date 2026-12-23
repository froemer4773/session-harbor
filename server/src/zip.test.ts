import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { FilesError } from "./filesPath.js";
import { ARCHIVE_LIMITS } from "./sessionTargets.js";
import { collect, readZip } from "./testSupport.js";
import { readTarEntries, zipStream, type ZipItem } from "./zip.js";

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

describe.skipIf(process.platform === "win32")("readTarEntries", () => {
  const bin = (n: number) => randomBytes(n);
  const longDir = "d".repeat(60);
  const longName = `${longDir}/${"n".repeat(80)}.bin`; // Pfad über 100 Zeichen

  /** Legt Dateien in einen Wegwerf-Ordner und packt sie mit dem echten tar in dieser Reihenfolge. */
  function pack(format: string, files: [string, Buffer][]) {
    const dir = mkdtempSync(path.join(tmpdir(), "tar-test-"));
    try {
      for (const [name, data] of files) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), data);
      }
      const list = Buffer.from(files.map(([n]) => `./${n}\0`).join(""));
      return execFileSync("tar", ["--null", "--no-recursion", `--format=${format}`, "-C", dir, "-T", "-", "-cf", "-"], { input: list, maxBuffer: 1 << 26 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const files: [string, Buffer][] = [
    ["leer", Buffer.alloc(0)],
    ["k", Buffer.from("kurz")],
    ["512", bin(512)],
    ["513", bin(513)],
    ["1023", bin(1023)],
    ["gross.bin", bin(100_000)],
    [longName, bin(700)],
    ["Übung ä", Buffer.from("ü")],
  ];

  async function read(tar: Buffer, chunk = 1000, counts?: number[]) {
    const input = Readable.from((function* () { for (let i = 0; i < tar.length; i += chunk) yield tar.subarray(i, i + chunk); })());
    const out: { size: number; isFile: boolean; name: string; data: Buffer }[] = [];
    for await (const e of readTarEntries(input, counts)) out.push({ size: e.size, isFile: e.isFile, name: e.name, data: await collect(e.body) });
    return out;
  }

  for (const format of ["gnu", "pax"]) {
    it(`liest ein ${format}-Archiv mit langen Namen, 0, 512 und 513 Byte in Reihenfolge`, async () => {
      const got = await read(pack(format, files));
      expect(got.map((e) => [e.size, e.isFile, e.name])).toEqual(files.map(([n, d]) => [d.length, true, `./${n}`]));
      files.forEach(([, data], i) => expect(got[i]!.data.equals(data), files[i]![0]).toBe(true));
    });
  }

  it("kommt mit beliebigen Stückgrößen des Eingabestroms zurecht (auch 1 Byte)", async () => {
    const small: [string, Buffer][] = [["a", bin(600)], ["b", Buffer.alloc(0)], ["c", bin(5)]];
    const tar = pack("gnu", small);
    for (const chunk of [1, 7, 511, 512, 513, 65536]) {
      const got = await read(tar, chunk);
      expect(got.map((e) => e.data.equals(small.find(([n]) => `./${n}` === e.name)![1]))).toEqual([true, true, true]);
    }
  });

  it("liest hintereinander stehende Archive (mehrere tar-Läufe) und Nullen zum Auffüllen am Ende", async () => {
    const one = pack("gnu", [["a", bin(600)]]);
    const two = pack("gnu", [["b", Buffer.alloc(0)], ["c", bin(512)]]);
    const got = await read(Buffer.concat([one, two, Buffer.alloc(3 * 512)]), 1000, [1, 2]);
    expect(got.map((e) => [e.name, e.size])).toEqual([["./a", 600], ["./b", 0], ["./c", 512]]);
    await expect(read(Buffer.concat([one, two.subarray(0, 600)]), 1000, [1, 2])).rejects.toMatchObject({ code: "ioError" });
  });

  it("ist streng: Einträge und Archive müssen genau den erwarteten Zahlen entsprechen", async () => {
    const one = pack("gnu", [["a", bin(600)]]);
    const two = pack("gnu", [["b", Buffer.alloc(0)], ["c", bin(512)]]);
    const both = Buffer.concat([one, two]);
    const ioError = { code: "ioError" };
    await expect(read(two, 1000, [1])).rejects.toMatchObject(ioError); // überzähliger Eintrag
    await expect(read(two, 1000, [3])).rejects.toMatchObject(ioError); // fehlender Eintrag
    await expect(read(both, 1000, [1])).rejects.toMatchObject(ioError); // überzähliges Archiv
    await expect(read(both)).rejects.toMatchObject(ioError); // ohne counts nur ein Archiv
    await expect(read(one, 1000, [1, 2])).rejects.toMatchObject(ioError); // fehlendes Archiv
    // Das erste Archiv ohne Endblöcke (nur Kopf und Daten), danach ein vollständiges: Die Einträge verschmelzen nicht still.
    const noEnd = one.subarray(0, 512 + 1024);
    await expect(read(Buffer.concat([noEnd, two]), 1000, [1, 2])).rejects.toMatchObject(ioError);
    expect((await read(both, 1000, [1, 2])).length).toBe(3);
  });

  it("überspringt einen Eintrag, dessen Inhalt der Aufrufer nicht liest", async () => {
    const input = Readable.from([pack("gnu", files)]);
    const sizes: number[] = [];
    for await (const e of readTarEntries(input)) {
      sizes.push(e.size);
      e.body.destroy();
    }
    expect(sizes).toEqual(files.map(([, d]) => d.length));
  });

  it("meldet Nicht-Dateien (Ordner, Symlink) mit isFile false", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tar-test-"));
    try {
      mkdirSync(path.join(dir, "o"));
      symlinkSync("o", path.join(dir, "l"));
      writeFileSync(path.join(dir, "f"), "x");
      const tar = execFileSync("tar", ["--null", "--no-recursion", "--format=gnu", "-C", dir, "-T", "-", "-cf", "-"], { input: Buffer.from("./o\0./l\0./f\0") });
      expect((await read(tar)).map((e) => [e.name, e.isFile, e.size])).toEqual([["./o/", false, 0], ["./l", false, 0], ["./f", true, 1]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bricht bei einem früh endenden Strom und bei zerstörten Köpfen mit Fehler ab", async () => {
    const tar = pack("gnu", [["a", bin(5000)]]);
    await expect(read(tar.subarray(0, 2000))).rejects.toMatchObject({ code: "ioError" }); // mitten in den Daten
    await expect(read(tar.subarray(0, 5632))).rejects.toMatchObject({ code: "ioError" }); // ohne Endblöcke
    await expect(read(Buffer.alloc(0))).rejects.toMatchObject({ code: "ioError" });
    const bad = Buffer.from(tar);
    bad[10] ^= 0xff; // Prüfsumme stimmt nicht mehr
    await expect(read(bad)).rejects.toMatchObject({ code: "ioError" });
  });

  it("liest die Größe auch in der Base-256-Schreibweise von GNU tar", async () => {
    const tar = Buffer.from(pack("gnu", [["a", Buffer.from("hallo")]]));
    tar.fill(0, 124, 136);
    tar[124] = 0x80;
    tar[135] = 5; // Bit 7 gesetzt: Zahl in den restlichen Bytes, hier 5
    tar.fill(0x20, 148, 156);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += tar[i]!;
    tar.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
    expect((await read(tar)).map((e) => [e.size, e.data.toString()])).toEqual([[5, "hallo"]]);
  });
});
