import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { code, describeSessionFiles, opts, src } from "./filesContract.js";
import { FilesError } from "./filesPath.js";
import { localFiles } from "./localFiles.js";
import { ARCHIVE_LIMITS, localTarget, type SessionFiles } from "./sessionTargets.js";
import { collect, FakeTmux, readZip } from "./testSupport.js";

// Echtes Dateisystem; nur `link` ist umhüllt, damit sich Dateisysteme ohne Hardlinks nachstellen lassen.
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, link: vi.fn(actual.link) };
});

// Die gemeinsamen Fälle stehen in filesContract.ts; hier nur, was es nur lokal gibt (Hardlink-Nachbildung, ZIP, Ziel).
describeSessionFiles("localFiles", localFiles, (env) => {
  let base: string;
  let root: string;
  let outside: string;
  let files: SessionFiles;
  beforeEach(() => {
    ({ base, root, outside, files } = env);
  });
  afterEach(() => {
    vi.mocked(fsp.link).mockClear();
  });
  const inRoot = (...p: string[]) => path.join(root, ...p);
  const put = (rel: string, content = "x") => writeFileSync(inRoot(rel), content);

  describe("ohne Hardlinks", () => {
    it("write kommt ohne Hardlinks aus", async () => {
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

    it("rename kommt ohne Hardlinks aus", async () => {
      put("a", "abc");
      vi.mocked(fsp.link).mockRejectedValueOnce(Object.assign(new Error("EPERM"), { code: "EPERM" }));
      await files.rename(["a"], ["b"]);
      expect(readdirSync(root)).toEqual(["b"]);
    });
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
