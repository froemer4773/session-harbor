import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FilesError } from "./filesPath.js";
import { localFiles } from "./localFiles.js";
import { ARCHIVE_LIMITS, localTarget, type SessionFiles } from "./sessionTargets.js";
import { collect, FakeTmux, readZip, tempProjectsDir } from "./testSupport.js";

// Echtes Dateisystem; nur `link` ist umhüllt, damit sich Dateisysteme ohne Hardlinks nachstellen lassen.
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, link: vi.fn(actual.link) };
});

let base: string; // enthält die Wurzel und daneben den Bereich „draußen“
let root: string;
let outside: string;
let files: SessionFiles;

beforeEach(() => {
  base = tempProjectsDir();
  root = path.join(base, "projekt");
  outside = path.join(base, "projekt-draussen"); // gleicher Namensanfang wie die Wurzel, mit Absicht
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(path.join(outside, "geheim.txt"), "geheim");
  files = localFiles(root);
});

afterEach(() => {
  vi.mocked(fsp.link).mockClear();
  rmSync(base, { recursive: true, force: true });
});

const inRoot = (...p: string[]) => path.join(root, ...p);
const put = (rel: string, content = "x") => writeFileSync(inRoot(rel), content);
const src = (...chunks: string[]) => Readable.from(chunks.map((c) => Buffer.from(c)));
const opts = (o: Partial<{ overwrite: boolean; maxBytes: number }> = {}) => ({ overwrite: false, maxBytes: 1000, ...o });

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof FilesError ? e.code : `kein FilesError: ${String(e)}`;
  }
  return "kein Fehler";
}

async function text(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString();
}

describe("localFiles", () => {
  describe("list und stat", () => {
    it("sortiert Ordner zuerst, dann nach Name ohne Groß-/Kleinschreibung", async () => {
      put("b.txt", "12345");
      put("A.txt");
      put("C.txt");
      put(".versteckt");
      mkdirSync(inRoot("z"));
      mkdirSync(inRoot("Y"));
      const { entries, skipped } = await files.list([]);
      expect(entries.map((e) => e.name)).toEqual(["Y", "z", ".versteckt", "A.txt", "b.txt", "C.txt"]);
      expect(skipped).toBe(0);
      expect(entries[0].type).toBe("dir");
      const b = entries.find((e) => e.name === "b.txt")!;
      expect(b).toMatchObject({ type: "file", size: 5 });
      expect(Math.abs(b.mtime - Date.now())).toBeLessThan(60_000);
      expect(Number.isInteger(b.mtime)).toBe(true);
    });

    it("blendet Teildateien aus und zählt nicht ansprechbare Namen", async () => {
      put(".x.txt.part-ab12cd");
      put("zeile\numbruch");
      put("ok");
      expect(await files.list([])).toMatchObject({ entries: [{ name: "ok" }], skipped: 1 });
    });

    it("zeigt Symlinks als link, auch bei Ziel innerhalb der Wurzel", async () => {
      put("ziel.txt");
      symlinkSync("ziel.txt", inRoot("innen"));
      symlinkSync(path.join(outside, "geheim.txt"), inRoot("aussen"));
      symlinkSync("gibtsnicht", inRoot("tot"));
      const types = Object.fromEntries((await files.list([])).entries.map((e) => [e.name, e.type]));
      expect(types).toEqual({ aussen: "link", innen: "link", tot: "link", "ziel.txt": "file" });
      expect((await files.stat(["innen"])).type).toBe("link");
    });

    it("listet Unterordner, meldet Datei und fehlenden Ordner", async () => {
      mkdirSync(inRoot("sub"));
      put("sub/a");
      symlinkSync("sub", inRoot("link"));
      expect((await files.list(["sub"])).entries.map((e) => e.name)).toEqual(["a"]);
      expect((await files.list(["link"])).entries.map((e) => e.name)).toEqual(["a"]);
      expect(await code(files.list(["sub", "a"]))).toBe("notADirectory");
      expect(await code(files.list(["fehlt"]))).toBe("notFound");
      expect(await code(localFiles(inRoot("keinprojekt")).list([]))).toBe("notFound");
    });

    it("stat liefert Datei, Wurzel und notFound", async () => {
      put("a", "abc");
      expect(await files.stat(["a"])).toMatchObject({ name: "a", type: "file", size: 3 });
      expect((await files.stat([])).type).toBe("dir");
      expect(await code(files.stat(["fehlt"]))).toBe("notFound");
    });
  });

  describe("Grenze der Wurzel", () => {
    it("lehnt .. und eingeschmuggelte Schrägstriche in jeder Aktion ab", async () => {
      for (const bad of [["..", "projekt-draussen", "geheim.txt"], ["../projekt-draussen/geheim.txt"], ["."], [""]]) {
        expect(await code(files.list(bad))).toBe("invalidName");
        expect(await code(files.stat(bad))).toBe("invalidName");
        expect(await code(files.read(bad))).toBe("invalidName");
        expect(await code(files.write(bad, src("x"), opts({ overwrite: true })))).toBe("invalidName");
        expect(await code(files.mkdir(bad))).toBe("invalidName");
        expect(await code(files.rename(bad, ["neu"]))).toBe("invalidName");
        expect(await code(files.remove(bad))).toBe("invalidName");
      }
      expect(readFileSync(path.join(outside, "geheim.txt"), "utf8")).toBe("geheim");
    });

    it("folgt keinem Ordner-Symlink nach draußen", async () => {
      symlinkSync(outside, inRoot("link"));
      put("a");
      expect(await code(files.list(["link"]))).toBe("outsideRoot");
      expect(await code(files.stat(["link", "geheim.txt"]))).toBe("outsideRoot");
      expect(await code(files.read(["link", "geheim.txt"]))).toBe("outsideRoot");
      expect(await code(files.read(["link", "fehlt", "x"]))).toBe("outsideRoot");
      expect(await code(files.write(["link", "x"], src("x"), opts()))).toBe("outsideRoot");
      expect(await code(files.mkdir(["link", "x"]))).toBe("outsideRoot");
      expect(await code(files.rename(["a"], ["link", "a"]))).toBe("outsideRoot");
      expect(await code(files.rename(["link", "geheim.txt"], ["b"]))).toBe("outsideRoot");
      expect(await code(files.remove(["link", "geheim.txt"]))).toBe("outsideRoot");
      expect(readdirSync(outside)).toEqual(["geheim.txt"]);
      expect(existsSync(inRoot("a"))).toBe(true);
    });

    it("erlaubt eine Wurzel, die selbst ein Symlink ist", async () => {
      put("a", "abc");
      symlinkSync(root, path.join(base, "alias"));
      const viaAlias = localFiles(path.join(base, "alias"));
      expect(await text((await viaAlias.read(["a"])).stream)).toBe("abc");
    });
  });

  describe("read", () => {
    it("liefert Größe und Inhalt, auch bei leerer Datei und Symlink innerhalb", async () => {
      put("a", "hallo");
      put("leer", "");
      symlinkSync("a", inRoot("innen"));
      for (const [name, want] of [["a", "hallo"], ["leer", ""], ["innen", "hallo"]]) {
        const { size, stream } = await files.read([name]);
        expect(size).toBe(want.length);
        expect(await text(stream)).toBe(want);
      }
    });

    it("lehnt Symlink nach draußen, Ordner und Fehlendes ab", async () => {
      symlinkSync(path.join(outside, "geheim.txt"), inRoot("aussen"));
      symlinkSync("aussen", inRoot("kette"));
      mkdirSync(inRoot("d"));
      expect(await code(files.read(["aussen"]))).toBe("outsideRoot");
      expect(await code(files.read(["kette"]))).toBe("outsideRoot");
      expect(await code(files.read(["d"]))).toBe("isDirectory");
      expect(await code(files.read(["fehlt"]))).toBe("notFound");
      expect(await code(files.read([]))).toBe("rootForbidden");
    });
  });

  describe("write", () => {
    it("legt eine Datei an, ohne Teildatei zu hinterlassen", async () => {
      expect(await files.write(["neu.txt"], src("ab", "cd"), opts({ maxBytes: 4 }))).toEqual({ size: 4 });
      expect(readFileSync(inRoot("neu.txt"), "utf8")).toBe("abcd");
      expect(readdirSync(root)).toEqual(["neu.txt"]);
    });

    it("nimmt auch einen Namen mit voller Länge", async () => {
      const name = "ü".repeat(127);
      await files.write([name], src("x"), opts());
      expect(readdirSync(root)).toEqual([name]);
    });

    it("überschreibt nur auf Wunsch", async () => {
      put("a", "alt");
      expect(await code(files.write(["a"], src("neu"), opts()))).toBe("exists");
      expect(readFileSync(inRoot("a"), "utf8")).toBe("alt");
      await files.write(["a"], src("neu"), opts({ overwrite: true }));
      expect(readFileSync(inRoot("a"), "utf8")).toBe("neu");
      expect(readdirSync(root)).toEqual(["a"]);
    });

    it("behält beim Überschreiben die Dateirechte", async () => {
      for (const mode of [0o600, 0o755, 0o444]) {
        const name = `m${mode.toString(8)}`;
        put(name, "alt");
        chmodSync(inRoot(name), mode);
        await files.write([name], src("neu"), opts({ overwrite: true }));
        expect(lstatSync(inRoot(name)).mode & 0o777).toBe(mode);
        expect(readFileSync(inRoot(name), "utf8")).toBe("neu");
      }
    });

    it("überschreibt nichts, was erst während des Hochladens entsteht", async () => {
      const slow = Readable.from((async function* () {
        yield Buffer.from("neu");
        put("a", "dazwischen");
      })());
      expect(await code(files.write(["a"], slow, opts()))).toBe("exists");
      expect(readFileSync(inRoot("a"), "utf8")).toBe("dazwischen");
      expect(readdirSync(root)).toEqual(["a"]);
    });

    it("ersetzt beim Überschreiben einen Symlink, nie sein Ziel", async () => {
      symlinkSync(path.join(outside, "geheim.txt"), inRoot("l"));
      expect(await code(files.write(["l"], src("neu"), opts()))).toBe("exists");
      await files.write(["l"], src("neu"), opts({ overwrite: true }));
      expect(lstatSync(inRoot("l")).isFile()).toBe(true);
      expect(lstatSync(inRoot("l")).mode & 0o111).toBe(0); // die 0777 des Symlinks gelten nicht für die neue Datei
      expect(readFileSync(path.join(outside, "geheim.txt"), "utf8")).toBe("geheim");
    });

    it("lehnt Ordner als Ziel und fehlende oder falsche Eltern ab", async () => {
      mkdirSync(inRoot("d"));
      put("f");
      expect(await code(files.write(["d"], src("x"), opts({ overwrite: true })))).toBe("isDirectory");
      expect(await code(files.write(["fehlt", "x"], src("x"), opts()))).toBe("notFound");
      expect(await code(files.write(["f", "x"], src("x"), opts()))).toBe("notADirectory");
      expect(await code(files.write([], src("x"), opts()))).toBe("rootForbidden");
    });

    it("bricht über maxBytes ab, ohne etwas zu hinterlassen; der Strom bleibt Sache des Aufrufers", async () => {
      const s = src("abc", "def", "ghi");
      expect(await code(files.write(["a"], s, opts({ maxBytes: 5 })))).toBe("tooLarge");
      expect(s.destroyed).toBe(false);
      s.destroy();
      expect(readdirSync(root)).toEqual([]);
      put("a", "alt");
      expect(await code(files.write(["a"], src("abcdef"), opts({ overwrite: true, maxBytes: 5 })))).toBe("tooLarge");
      expect(readFileSync(inRoot("a"), "utf8")).toBe("alt");
      expect(readdirSync(root)).toEqual(["a"]);
    });

    it("hinterlässt nichts, wenn der Strom mittendrin abbricht", async () => {
      // Hier nur festhalten, geprüft wird nach dem Aufruf: Ein Fehler im Strom ginge als `ioError` unter.
      let during: string[] = [];
      const broken = Readable.from((async function* () {
        yield Buffer.from("halb");
        during = readdirSync(root);
        throw new Error("Verbindung weg");
      })());
      expect(await code(files.write(["a"], broken, opts()))).toBe("ioError");
      expect(during).toEqual([expect.stringMatching(/^\.a\.part-/)]);
      expect(readdirSync(root)).toEqual([]);

      const closed = new PassThrough();
      closed.write("halb");
      const p = code(files.write(["a"], closed, opts()));
      setTimeout(() => closed.destroy(), 30); // Abbruch ohne Fehler (Browser schließt die Verbindung)
      expect(await p).toBe("ioError");
      expect(readdirSync(root)).toEqual([]);

      const early = new PassThrough();
      const q = code(files.write(["a"], early, opts()));
      early.destroy(new Error("sofort weg")); // Fehler, bevor das Lesen beginnt
      expect(await q).toBe("ioError");
      expect(readdirSync(root)).toEqual([]);
    });

    it("kommt ohne Hardlinks aus", async () => {
      for (const errno of ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV"]) {
        vi.mocked(fsp.link).mockRejectedValueOnce(Object.assign(new Error(errno), { code: errno }));
        await files.write([errno], src("x"), opts());
        expect(readFileSync(inRoot(errno), "utf8")).toBe("x");
      }
      vi.mocked(fsp.link).mockImplementationOnce(async () => {
        put("spaet", "dazwischen");
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      });
      expect(await code(files.write(["spaet"], src("x"), opts()))).toBe("exists");
      expect(readFileSync(inRoot("spaet"), "utf8")).toBe("dazwischen");
      expect(readdirSync(root).filter((n) => n.includes(".part-"))).toEqual([]);
    });
  });

  it("lehnt Namen von Teildateien als Ziel ab, weil die Liste sie ausblendet", async () => {
    const part = ".a.part-ab12";
    put("a");
    mkdirSync(inRoot("d"));
    for (const target of [[part], ["d", part]]) {
      expect(await code(files.write(target, src("x"), opts({ overwrite: true })))).toBe("invalidName");
      expect(await code(files.mkdir(target))).toBe("invalidName");
      expect(await code(files.rename(["a"], target))).toBe("invalidName");
    }
    expect(readdirSync(root).sort()).toEqual(["a", "d"]);
    expect(readdirSync(inRoot("d"))).toEqual([]);
    // Eine liegen gebliebene Teildatei lässt sich weiter umbenennen und löschen.
    put(part);
    await files.rename([part], ["gerettet"]);
    put(part);
    await files.remove([part]);
    expect(readdirSync(root).sort()).toEqual(["a", "d", "gerettet"]);
  });

  it("mkdir legt genau einen Ordner an", async () => {
    await files.mkdir(["d"]);
    expect(lstatSync(inRoot("d")).isDirectory()).toBe(true);
    expect(await code(files.mkdir(["d"]))).toBe("exists");
    expect(await code(files.mkdir(["fehlt", "d"]))).toBe("notFound");
    expect(await code(files.mkdir([]))).toBe("rootForbidden");
  });

  describe("rename", () => {
    it("benennt um und verschiebt Dateien, Ordner und Symlinks", async () => {
      put("a", "abc");
      mkdirSync(inRoot("d"));
      put("d/x");
      mkdirSync(inRoot("ziel"));
      symlinkSync(path.join(outside, "geheim.txt"), inRoot("l"));
      await files.rename(["a"], ["b"]);
      await files.rename(["b"], ["ziel", "b"]);
      await files.rename(["d"], ["ziel", "e"]);
      await files.rename(["l"], ["ziel", "l"]);
      expect(readdirSync(root)).toEqual(["ziel"]);
      expect(readFileSync(inRoot("ziel", "b"), "utf8")).toBe("abc");
      expect(existsSync(inRoot("ziel", "e", "x"))).toBe(true);
      expect(lstatSync(inRoot("ziel", "l")).isSymbolicLink()).toBe(true);
    });

    it("überschreibt nie, auch keinen leeren Ordner oder toten Symlink", async () => {
      put("a", "a");
      put("b", "b");
      mkdirSync(inRoot("d"));
      mkdirSync(inRoot("leer"));
      symlinkSync("gibtsnicht", inRoot("tot"));
      for (const [from, to] of [["a", "b"], ["a", "a"], ["a", "leer"], ["d", "leer"], ["d", "d"], ["a", "tot"], ["d", "tot"]]) {
        expect(await code(files.rename([from], [to])), `${from} -> ${to}`).toBe("exists");
      }
      expect(readFileSync(inRoot("b"), "utf8")).toBe("b");
      expect(readdirSync(root).sort()).toEqual(["a", "b", "d", "leer", "tot"]);
    });

    it("verschiebt keinen Ordner in sich selbst, auch nicht über einen Symlink", async () => {
      mkdirSync(inRoot("a"));
      mkdirSync(inRoot("a", "tief"));
      symlinkSync("a/tief", inRoot("link"));
      expect(await code(files.rename(["a"], ["a", "b"]))).toBe("intoItself");
      expect(await code(files.rename(["a"], ["link", "b"]))).toBe("intoItself");
      mkdirSync(inRoot("ab"));
      await files.rename(["a"], ["ab", "a"]); // gleicher Namensanfang ist kein Unterordner
      expect(existsSync(inRoot("ab", "a", "tief"))).toBe(true);
    });

    it("verschiebt einen Symlink in den Ordner, auf den er zeigt", async () => {
      mkdirSync(inRoot("d"));
      symlinkSync("d", inRoot("l"));
      await files.rename(["l"], ["l", "l2"]);
      expect(readdirSync(root)).toEqual(["d"]);
      expect(lstatSync(inRoot("d", "l2")).isSymbolicLink()).toBe(true);
      put("f");
      expect(await code(files.rename(["f"], ["f", "x"]))).toBe("notADirectory");
    });

    it("lehnt Wurzel und Fehlendes ab", async () => {
      put("a");
      expect(await code(files.rename([], ["b"]))).toBe("rootForbidden");
      expect(await code(files.rename(["a"], []))).toBe("rootForbidden");
      expect(await code(files.rename(["fehlt"], ["b"]))).toBe("notFound");
      expect(await code(files.rename(["a"], ["fehlt", "b"]))).toBe("notFound");
    });

    it("kommt ohne Hardlinks aus", async () => {
      put("a", "abc");
      vi.mocked(fsp.link).mockRejectedValueOnce(Object.assign(new Error("EPERM"), { code: "EPERM" }));
      await files.rename(["a"], ["b"]);
      expect(readdirSync(root)).toEqual(["b"]);
    });
  });

  it("remove löscht Datei, Ordner mit Inhalt und nur den Symlink selbst", async () => {
    put("a");
    mkdirSync(inRoot("d", "e"), { recursive: true });
    put("d/e/x");
    symlinkSync(outside, inRoot("d", "raus")); // Symlink im gelöschten Ordner
    symlinkSync(outside, inRoot("ordnerlink"));
    symlinkSync(path.join(outside, "geheim.txt"), inRoot("dateilink"));
    for (const n of ["a", "d", "ordnerlink", "dateilink"]) await files.remove([n]);
    expect(readdirSync(root)).toEqual([]);
    expect(readFileSync(path.join(outside, "geheim.txt"), "utf8")).toBe("geheim");
    expect(await code(files.remove(["a"]))).toBe("notFound");
    expect(await code(files.remove([]))).toBe("rootForbidden");
    expect(existsSync(root)).toBe(true);
  });

  it("Fehlermeldungen verraten keine absoluten Pfade", async () => {
    await expect(files.read(["fehlt"])).rejects.toSatisfy((e: Error) => !e.message.includes(base));
  });

  describe("archive", () => {
    const zipped = async (...a: Parameters<SessionFiles["archive"]>) =>
      Object.fromEntries(readZip(await collect(files.archive(...a))).map((e) => [e.name, e.data.toString()]));

    it("packt Ordner rekursiv und sortiert, leere Ordner als eigener Eintrag", async () => {
      mkdirSync(inRoot("x", "reports", "tief"), { recursive: true });
      mkdirSync(inRoot("x", "reports", "leer"));
      put("x/reports/z.txt", "z");
      put("x/reports/Übung ä.txt", "ü");
      put("x/reports/tief/a", "a");
      put("einzeln.txt", "e");
      const names = readZip(await collect(files.archive([["x", "reports"], ["einzeln.txt"]]))).map((e) => e.name);
      expect(names).toEqual(["einzeln.txt", "reports/leer/", "reports/tief/a", "reports/z.txt", "reports/Übung ä.txt"]);
      expect(await zipped([["x", "reports"]])).toEqual({ "reports/leer/": "", "reports/tief/a": "a", "reports/z.txt": "z", "reports/Übung ä.txt": "ü" });
      expect(await zipped([["x", "reports", "leer"]])).toEqual({ "leer/": "" });
    });

    it("überspringt Symlinks, Teildateien und nicht ansprechbare Namen", async () => {
      mkdirSync(inRoot("d"));
      put("d/a", "a");
      put("d/.b.part-abcdef");
      put("d/zeile\numbruch");
      put(".c.part-abcdef");
      symlinkSync(outside, inRoot("d", "raus"));
      symlinkSync(inRoot("d", "a"), inRoot("d", "link"));
      symlinkSync(inRoot("d"), inRoot("ordnerlink"));
      expect(await zipped([["d"], ["ordnerlink"], [".c.part-abcdef"]])).toEqual({ "d/a": "a" });
      expect(await zipped([["ordnerlink"]])).toEqual({});
    });

    it("meldet Fehlendes, die Wurzel und Pfade nach draußen", async () => {
      put("a");
      symlinkSync(outside, inRoot("raus"));
      expect(await code(zipped([["a"], ["fehlt"]]))).toBe("notFound");
      expect(await code(zipped([[]]))).toBe("rootForbidden");
      expect(await code(zipped([["raus", "geheim.txt"]]))).toBe("outsideRoot");
    });

    it("nimmt doppelt genannte Pfade einmal, gleiche Namen aus verschiedenen Ordnern lehnt es ab", async () => {
      mkdirSync(inRoot("d"));
      put("a", "1");
      put("d/a", "2");
      expect(await zipped([["a"], ["a"]])).toEqual({ a: "1" });
      expect(await code(zipped([["a"], ["d", "a"]]))).toBe("exists");
    });

    it("hält die Obergrenzen vor dem ersten Byte ein", async () => {
      mkdirSync(inRoot("d"));
      for (const n of ["a", "b", "c"]) put(`d/${n}`, "12");
      const first = (limits: { maxFiles: number; maxBytes: number }) =>
        new Promise((resolve) => {
          const zip = files.archive([["d"]], limits);
          zip.once("data", () => {
            resolve("Daten");
            zip.destroy();
          });
          zip.once("error", (e) => resolve((e as FilesError).code));
        });
      expect(await first({ maxFiles: 3, maxBytes: 6 })).toBe("Daten");
      expect(await first({ maxFiles: 2, maxBytes: 6 })).toBe("tooLarge");
      expect(await first({ maxFiles: 3, maxBytes: 5 })).toBe("tooLarge");
      expect(ARCHIVE_LIMITS).toEqual({ maxFiles: 5000, maxBytes: 2 * 1024 ** 3 });
    });

    it("übernimmt die Änderungszeit von Dateien und leeren Ordnern", async () => {
      mkdirSync(inRoot("d", "leer"), { recursive: true });
      put("d/a");
      const when = new Date(2024, 1, 29, 13, 45, 30);
      utimesSync(inRoot("d", "a"), when, when);
      utimesSync(inRoot("d", "leer"), when, when);
      const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
      const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
      const entries = readZip(await collect(files.archive([["d"]])));
      expect(entries.map((e) => [e.name, e.time, e.date])).toEqual([["d/a", time, date], ["d/leer/", time, date]]);
    });

    it.skipIf(process.getuid?.() === 0)("meldet eine nicht lesbare Datei vor dem ersten Byte", async () => {
      mkdirSync(inRoot("d"));
      put("d/a");
      put("d/b");
      chmodSync(inRoot("d", "b"), 0);
      const zip = files.archive([["d"]]);
      const data = vi.fn();
      zip.on("data", data);
      const err = await new Promise((resolve) => zip.once("error", resolve).once("end", () => resolve("Ende")));
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(data).not.toHaveBeenCalled();
    });

    describe("Änderungen während des Packens", () => {
      const big = "a".repeat(1024 * 1024); // mehr als der Puffer: Beim ersten Stück ist weder a fertig gelesen noch b offen

      /** Packt und führt `change` nach dem ersten Stück aus, also nach dem Durchlauf; das Ergebnis prüft auch unzip. */
      async function zippedWhile(change: () => void, ...rels: string[][]): Promise<Record<string, string>> {
        const chunks: Buffer[] = [];
        for await (const chunk of files.archive(rels)) {
          if (chunks.length === 0) change();
          chunks.push(chunk as Buffer);
        }
        const zip = Buffer.concat(chunks);
        const target = path.join(outside, "t.zip");
        writeFileSync(target, zip);
        const { error, stdout } = spawnSync("unzip", ["-t", target], { encoding: "utf8" });
        if (!error) expect(stdout).toContain("No errors detected"); // ohne unzip bleibt die eigene Prüfung
        return Object.fromEntries(readZip(zip).map((e) => [e.name, e.data.toString()]));
      }

      it("eine wachsende Datei kommt mit der Größe beim Öffnen ins ZIP", async () => {
        put("a", big);
        put("b", "kurz");
        const got = await zippedWhile(() => {
          appendFileSync(inRoot("a"), "mehr!");
          put("b", "jetzt länger"); // b ist noch nicht offen: der neue Inhalt zählt
        }, ["a"], ["b"]);
        expect(got.a === big).toBe(true);
        expect(got.b).toBe("jetzt länger");
      });

      it("eine vor dem Öffnen gelöschte Datei fehlt im ZIP, auch samt Ordner", async () => {
        mkdirSync(inRoot("d"));
        put("a", big);
        put("b");
        put("c", "bleibt");
        put("d/x");
        const got = await zippedWhile(() => {
          rmSync(inRoot("b"));
          rmSync(inRoot("d"), { recursive: true });
        }, ["a"], ["b"], ["c"], ["d"]);
        expect(Object.keys(got)).toEqual(["a", "c"]);
        expect(got.c).toBe("bleibt");
      });

      it("eine beim Lesen gekürzte Datei kommt mit den gelesenen Bytes ins ZIP", async () => {
        put("a", big);
        put("b", "danach");
        const got = await zippedWhile(() => truncateSync(inRoot("a"), 700_000), ["a"], ["b"]);
        expect(got.a!.length).toBe(700_000);
        expect(got.b).toBe("danach");
      });

      it("hält die Obergrenze auch mit den Größen beim Öffnen ein", async () => {
        put("a", big);
        put("b", "kurz");
        const read = async () => {
          for await (const _ of files.archive([["a"], ["b"]], { maxFiles: 2, maxBytes: big.length + 4 })) put("b", "länger");
        };
        expect(await code(read())).toBe("tooLarge");
      });
    });
  });

  it("localTarget.files liest den Projektordner bei jedem Aufruf frisch", async () => {
    put("a");
    const cfg = { tmux: new FakeTmux(), projectsDir: outside, claudeBin: "/opt/claude", claudeConfigFile: path.join(base, "c.json") };
    const target = localTarget(cfg);
    expect(await code(target.files("projekt").list([]))).toBe("notFound");
    cfg.projectsDir = base;
    expect((await target.files("projekt").list([])).entries.map((e) => e.name)).toEqual(["a"]);
  });
});
