import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { de } from "./locales/de";
import { en } from "./locales/en";

const platzhalter = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("Wörterbücher", () => {
  it("haben dieselben Schlüssel", () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
  });

  it("haben je Schlüssel dieselben Platzhalter", () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(platzhalter(de[key]), key).toEqual(platzhalter(en[key]));
    }
  });
});

// Alle Fehlercodes, die der Server per sendError(<reply>, <status>, "<code>" verschickt.
export function extractCodes(source: string): string[] {
  return [...source.matchAll(/sendError\(\s*\w+,\s*\d+,\s*"([^"]+)"/g)].map((m) => m[1] as string);
}

// Codes, die nicht direkt an sendError stehen, sondern über problem("<code>", …) (Anforderungen an einen Host).
export function extractProblemCodes(source: string): string[] {
  return [...source.matchAll(/\bproblem\(\s*"([^"]+)"/g)].map((m) => m[1] as string);
}

// Codes, die als Objekt-Literal `code: "<code>"` stehen (setupFailure in setup.ts, Überspringgründe in backup.ts).
// `hintCode:` zählt nicht mit (großes C, eigene Prüfung host.hint.<code>).
export function extractLiteralCodes(source: string): string[] {
  return [...source.matchAll(/\bcode:\s*"([^"]+)"/g)].map((m) => m[1] as string);
}

// Alle hintCodes aus `hintCode: "<code>"` (Hinweise der Host-Prüfung).
export function extractHintCodes(source: string): string[] {
  return [...source.matchAll(/\bhintCode:\s*"([^"]+)"/g)].map((m) => m[1] as string);
}

export function missingHintCodes(codes: string[]): string[] {
  return codes.filter((c) => !(`host.hint.${c}` in en) || !(`host.hint.${c}` in de));
}

export function missingCodes(codes: string[]): string[] {
  return codes.filter((c) => !(`err.${c}` in en) || !(`err.${c}` in de));
}

describe("Fehlercodes des Servers", () => {
  it("die Prüfung erkennt vorhandene und fehlende Codes", () => {
    const probe = `
      sendError(reply, 409, "demo.missing", "x");
      return sendError(
        reply,
        400, "common.unauthorized", "y", { a: 1 });
      reply.code(400).send({ error: "alt" });
    `;
    expect(extractCodes(probe)).toEqual(["demo.missing", "common.unauthorized"]);
    expect(missingCodes(extractCodes(probe))).toEqual(["demo.missing"]);
  });

  it("die Prüfung erkennt Codes aus problem(...)-Aufrufen", () => {
    const probe = `
      return problem("common.notFound", "x");
      return problem(
        "demo.missing", "y", { a: 1 });
      const unproblem = other("nope");
    `;
    expect(extractProblemCodes(probe)).toEqual(["common.notFound", "demo.missing"]);
    expect(missingCodes(extractProblemCodes(probe))).toEqual(["demo.missing"]);
  });

  it("die Prüfung erkennt Codes aus code: \"...\"-Literalen, aber keine hintCodes", () => {
    const probe = `
      return { code: "x.y", message: "a" };
      return { hintCode: "z", hint: "b" };
      return { code:   "demo.missing" };
    `;
    expect(extractLiteralCodes(probe)).toEqual(["x.y", "demo.missing"]);
    expect(missingCodes(extractLiteralCodes(probe))).toEqual(["x.y", "demo.missing"]);
  });

  it("jeder Code in server/src hat err.<code> in en und de", () => {
    const dir = fileURLToPath(new URL("../../server/src/", import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(0);
    const codes = files.flatMap((f) => {
      const source = readFileSync(dir + f, "utf8");
      return [...extractCodes(source), ...extractProblemCodes(source), ...extractLiteralCodes(source)];
    });
    expect(missingCodes(codes)).toEqual([]);
  });
});

describe("Docker-Fehlercodes", () => {
  // Fängt auch Codes ab, die weder an sendError noch an problem() stehen: Vorlagenprüfung (`bad("docker.…")`), Auftragsfehler
  // (`new JobError("docker.…")`, `new DockerError("docker.…")`) und Typangaben. Meldungen von docker.sock o. Ä. sind keine Codes.
  const NO_CODE = new Set(["docker.sock", "docker.usable", "docker.hintCode", "docker.installed"]);
  it("jeder Code \"docker.…\" in server/src/docker*.ts hat err.<code> in en und de", () => {
    const dir = fileURLToPath(new URL("../../server/src/", import.meta.url));
    const files = readdirSync(dir).filter((f) => /^docker.*\.ts$/.test(f) && !f.endsWith(".test.ts"));
    expect(files).toContain("dockerTemplates.ts");
    const codes = [...new Set(files.flatMap((f) => [...readFileSync(dir + f, "utf8").matchAll(/"(docker\.[A-Za-z]+(?:\.[A-Za-z]+)?)"/g)].map((m) => m[1] as string)))].filter(
      (c) => !NO_CODE.has(c),
    );
    expect(codes.length).toBeGreaterThanOrEqual(30);
    expect(missingCodes(codes)).toEqual([]);
  });
});

describe("hintCodes der Host-Prüfung", () => {
  it("die Prüfung erkennt vorhandene und fehlende hintCodes", () => {
    const probe = `
      return { state: "x", hintCode: "hostkey", hint: "a" };
      return { hintCode:   "demoMissing" };
      const hintCodeX = "nein";
    `;
    expect(extractHintCodes(probe)).toEqual(["hostkey", "demoMissing"]);
    expect(missingHintCodes(extractHintCodes(probe))).toEqual(["demoMissing"]);
  });

  it("jeder hintCode in host.ts und hosts.ts hat host.hint.<code> in en und de", () => {
    const dir = fileURLToPath(new URL("../../server/src/", import.meta.url));
    const codes = ["host.ts", "hosts.ts"].flatMap((f) => extractHintCodes(readFileSync(dir + f, "utf8")));
    expect(codes.length).toBeGreaterThanOrEqual(8);
    expect(missingHintCodes(codes)).toEqual([]);
  });
});

describe("Hinweis zum ZIP auf Fremdhosts", () => {
  it("steht als eigener Text in beiden Sprachen, der allgemeine ioError-Text bleibt neutral", () => {
    for (const dict of [en, de] as Record<string, string>[]) {
      expect(dict["files.zipHintRemote"]).toMatch(/ZIP/);
      expect(dict["err.files.ioError"]).not.toMatch(/ZIP/);
    }
  });
});
