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

  it("jeder Code in server/src hat err.<code> in en und de", () => {
    const dir = fileURLToPath(new URL("../../server/src/", import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(0);
    const codes = files.flatMap((f) => {
      const source = readFileSync(dir + f, "utf8");
      return [...extractCodes(source), ...extractProblemCodes(source)];
    });
    expect(missingCodes(codes)).toEqual([]);
  });
});
