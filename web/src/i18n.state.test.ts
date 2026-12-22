import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Modulzustand in i18n.ts: je Test frisch laden und Browser-Umgebung als Attrappe setzen.
function speicher() {
  const daten = new Map<string, string>();
  return {
    daten,
    getItem: (k: string) => daten.get(k) ?? null,
    setItem: (k: string, v: string) => void daten.set(k, v),
    removeItem: (k: string) => void daten.delete(k),
  };
}

async function laden() {
  vi.resetModules();
  return import("./i18n");
}

describe("i18n Modulzustand", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("startet ohne window und ohne Browsersprachen auf en", async () => {
    vi.stubGlobal("navigator", { languages: [] });
    const m = await laden();
    expect(m.getChoice()).toBe("auto");
    expect(m.getLang()).toBe("en");
  });

  it("folgt bei auto der Browsersprache", async () => {
    vi.stubGlobal("navigator", { languages: ["fr-FR", "de-AT"] });
    const m = await laden();
    expect(m.getLang()).toBe("de");
  });

  it("setChoice speichert, benachrichtigt und ändert die Sprache", async () => {
    const s = speicher();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", s);
    vi.stubGlobal("navigator", { languages: [] });
    const m = await laden();
    const fn = vi.fn();
    const ab = m.subscribe(fn);
    m.setChoice("de");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(m.getLang()).toBe("de");
    expect(m.getChoice()).toBe("de");
    expect(s.daten.get("lang")).toBe("de");
    expect(m.t("i18n.probe", { name: "Pi" })).toBe("Hallo Pi");
    m.setChoice("auto");
    expect(s.daten.has("lang")).toBe(false);
    expect(m.getLang()).toBe("en");
    ab();
    m.setChoice("de");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("liest eine gespeicherte Wahl beim Start", async () => {
    const s = speicher();
    s.daten.set("lang", "de");
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", s);
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    const m = await laden();
    expect(m.getChoice()).toBe("de");
    expect(m.getLang()).toBe("de");
  });
});
