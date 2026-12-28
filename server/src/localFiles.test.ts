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

// /proc meldet Größe 0, obwohl Inhalt da ist; ohne Prüfung käme still eine leere Datei an. Wurzel ist nur dieser Ordner.
describe.runIf(process.platform === "linux")("localFiles: virtuelle Dateien", () => {
  it("meldet einen Fehler statt einer leeren Datei", async () => {
    await expect(localFiles("/proc/sys/kernel").read(["ostype"])).rejects.toMatchObject({ code: "ioError" });
  });
});
