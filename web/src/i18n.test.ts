import { describe, expect, it } from "vitest";
import { detectLanguage, interpolate, readChoice, translate, writeChoice } from "./i18n";

describe("detectLanguage", () => {
  it("nimmt die gespeicherte Wahl vor der Browsersprache", () => {
    expect(detectLanguage("de", ["en"])).toBe("de");
    expect(detectLanguage("en", ["de"])).toBe("en");
  });

  it("nutzt bei kaputter gespeicherter Sprache die Browsersprache", () => {
    expect(detectLanguage("fr", ["de"])).toBe("de");
    expect(detectLanguage("", ["de"])).toBe("de");
    expect(detectLanguage("fr", [])).toBe("en");
  });

  it("erkennt den Hauptteil der Browsersprache", () => {
    expect(detectLanguage(null, ["de-AT"])).toBe("de");
    expect(detectLanguage(null, ["DE"])).toBe("de");
    expect(detectLanguage(null, ["de_DE"])).toBe("de");
    expect(detectLanguage(null, ["fr-FR", "de"])).toBe("de");
  });

  it("fällt ohne passende Sprache auf Englisch zurück", () => {
    expect(detectLanguage(null, [])).toBe("en");
    expect(detectLanguage(null, ["fr-FR"])).toBe("en");
  });
});

describe("readChoice / writeChoice", () => {
  it("liest gültige Werte und alles andere als auto", () => {
    expect(readChoice({ getItem: () => "de" })).toBe("de");
    expect(readChoice({ getItem: () => "en" })).toBe("en");
    expect(readChoice({ getItem: () => "fr" })).toBe("auto");
    expect(readChoice({ getItem: () => "" })).toBe("auto");
    expect(readChoice({ getItem: () => null })).toBe("auto");
    expect(readChoice(undefined)).toBe("auto");
  });

  it("verschluckt Ausnahmen des Speichers", () => {
    const wirft = () => {
      throw new Error("gesperrt");
    };
    expect(readChoice({ getItem: wirft })).toBe("auto");
    expect(() => writeChoice({ setItem: wirft, removeItem: wirft }, "de")).not.toThrow();
    expect(() => writeChoice({ setItem: wirft, removeItem: wirft }, "auto")).not.toThrow();
    expect(() => writeChoice(undefined, "de")).not.toThrow();
  });

  it("speichert die Sprache und löscht den Schlüssel bei auto", () => {
    const calls: string[] = [];
    const storage = {
      setItem: (k: string, v: string) => calls.push(`set ${k}=${v}`),
      removeItem: (k: string) => calls.push(`remove ${k}`),
    };
    writeChoice(storage, "de");
    writeChoice(storage, "auto");
    expect(calls).toEqual(["set lang=de", "remove lang"]);
  });
});

describe("interpolate", () => {
  it("ersetzt Platzhalter und lässt fehlende Werte stehen", () => {
    expect(interpolate("a {n} b {x}", { n: 2 })).toBe("a 2 b {x}");
    expect(interpolate("ohne")).toBe("ohne");
  });
});

describe("translate", () => {
  it("übersetzt den Probeschlüssel je Sprache", () => {
    expect(translate("en", "i18n.probe", { name: "Pi" })).toBe("Hello {name}".replace("{name}", "Pi"));
    expect(translate("de", "i18n.probe", { name: "Pi" })).toBe("Hallo Pi");
    expect(translate("de", "i18n.probe")).toBe("Hallo {name}");
  });
});
