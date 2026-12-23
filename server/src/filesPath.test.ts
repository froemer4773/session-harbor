import { describe, expect, it } from "vitest";
import { FilesError, isPartName, joinRel, parseName, parseRel } from "./filesPath.js";

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof FilesError ? e.code : "other";
  }
  return undefined;
}

describe("filesPath", () => {
  it("zerlegt relative Pfade in Teile", () => {
    expect(parseRel("a/b.txt")).toEqual(["a", "b.txt"]);
    expect(parseRel("", { allowRoot: true })).toEqual([]);
    expect(code(() => parseRel(""))).toBe("rootForbidden");
  });

  it("lehnt gefährliche Pfade ab", () => {
    for (const bad of ["../x", "a/../b", "/etc", "a//b", "a/./b", "a\u0000b", "a\nb", "a\tb", "a\\b", "a\u007fb", "x".repeat(256), ("a".repeat(100) + "/").repeat(41) + "a", 5, null, undefined, {}]) {
      expect(code(() => parseRel(bad)), String(bad)).toBe("invalidName");
    }
    expect(code(() => parseRel("a".repeat(255)))).toBeUndefined();
    const lang = ("a".repeat(63) + "/").repeat(63) + "a".repeat(64); // 4096 Zeichen
    expect(lang.length).toBe(4096);
    expect(code(() => parseRel(lang))).toBeUndefined();
    expect(code(() => parseRel(lang + "a"))).toBe("invalidName");
  });

  it("misst die Länge eines Namens in Bytes (Grenze des Dateisystems)", () => {
    expect(code(() => parseRel("ü".repeat(127)))).toBeUndefined(); // 254 Bytes
    expect(code(() => parseRel("ü".repeat(128)))).toBe("invalidName"); // 256 Bytes
    expect(code(() => parseName("ü".repeat(128)))).toBe("invalidName");
  });

  it("erlaubt Sonderzeichen in Namen", () => {
    expect(parseRel("Über mich #1 %20.md")).toEqual(["Über mich #1 %20.md"]);
    expect(parseRel(".gitignore")).toEqual([".gitignore"]);
  });

  it("parseName nimmt nur einen Namen", () => {
    expect(parseName("a.txt")).toBe("a.txt");
    expect(code(() => parseName("a/b"))).toBe("invalidName");
    expect(code(() => parseName(".."))).toBe("invalidName");
    expect(code(() => parseName(""))).toBe("invalidName");
  });

  it("erkennt Teildateien", () => {
    expect(isPartName(".x.part-ab12")).toBe(true);
    expect(isPartName(".x.part-ab1")).toBe(false);
    expect(isPartName("x.part")).toBe(false);
  });

  it("joinRel verbindet mit Schrägstrich", () => {
    expect(joinRel(["a", "b"])).toBe("a/b");
    expect(joinRel([])).toBe("");
  });

  it("FilesError trägt den Code", () => {
    const e = new FilesError("hostUnreachable", "x");
    expect(e.code).toBe("hostUnreachable");
    expect(e instanceof Error).toBe(true);
  });
});
