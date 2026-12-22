import { describe, expect, it } from "vitest";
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
