import { describe, expect, it } from "vitest";
import { joinWrapped, takeSteps, wheelSequence } from "./terminalGestures";

describe("wheelSequence", () => {
  it("liefert SGR-Rad hoch und runter", () => {
    expect(wheelSequence("up", 5, 7)).toBe("\x1b[<64;5;7M");
    expect(wheelSequence("down", 5, 7)).toBe("\x1b[<65;5;7M");
  });
  it("hält Spalte und Zeile bei mindestens 1", () => {
    expect(wheelSequence("up", 0, -3)).toBe("\x1b[<64;1;1M");
  });
});

describe("takeSteps", () => {
  it("sammelt kleine Bewegungen, bis eine Zeile voll ist", () => {
    let r = takeSteps(0, 10, 20);
    expect(r).toEqual({ steps: 0, rest: 10 });
    r = takeSteps(r.rest, 15, 20);
    expect(r.steps).toBe(1);
    expect(r.rest).toBeCloseTo(5);
  });
  it("zählt Richtung mit Vorzeichen", () => {
    expect(takeSteps(0, -45, 20)).toEqual({ steps: -2, rest: -5 });
  });
  it("tut bei ungültiger Zeilenhöhe nichts", () => {
    expect(takeSteps(3, 50, 0)).toEqual({ steps: 0, rest: 3 });
  });
});

describe("joinWrapped", () => {
  it("fügt umgebrochene Zeilen ohne Umbruch und ohne Verlust von Leerzeichen zusammen", () => {
    const text = joinWrapped([
      { text: "sk-ant-abc ", wrapped: false },
      { text: "def123", wrapped: true },
      { text: "nächste Zeile   ", wrapped: false },
    ]);
    expect(text).toBe("sk-ant-abc def123\nnächste Zeile");
  });
  it("entfernt leere Zeilen am Ende", () => {
    expect(joinWrapped([{ text: "a", wrapped: false }, { text: "   ", wrapped: false }, { text: "", wrapped: false }])).toBe("a");
  });
  it("behandelt eine Fortsetzung ohne Vorgängerzeile als eigene Zeile", () => {
    expect(joinWrapped([{ text: "x", wrapped: true }])).toBe("x");
  });
});
