import { describe, expect, test } from "vitest";
import type { HostCheck } from "./Host";
import { chipsFor, memGb } from "./hostSummary";

const ok = (over: { claude?: boolean; docker?: "none" | "usable" | "unusable" } = {}): HostCheck => ({
  connection: "ok",
  tmux: { installed: true },
  claude: { installed: over.claude ?? true, path: "/x" },
  docker: over.docker === "usable" ? { installed: true, usable: true } : over.docker === "unusable" ? { installed: true, usable: false } : { installed: false, usable: false },
  login: { state: "angemeldet" },
  user: { name: "pi", home: "/home/pi", projectsDir: "/p", projectsDirExists: true },
});

describe("Zählchen der Host-Zeile", () => {
  test("solange die Prüfung läuft, keine Chips", () => {
    expect(chipsFor({ check: undefined, sessionsRunning: 2 })).toEqual([]);
  });
  test("Claude Code und Docker mit Zahlen", () => {
    const chips = chipsFor({ check: ok({ docker: "usable" }), containersRunning: 5, sessionsRunning: 3 });
    expect(chips.map((c) => [c.kind, c.value, c.dim])).toEqual([["claude", "3", false], ["docker", "5", false]]);
  });
  test("Einzahl und Mehrzahl im Hilfetext", () => {
    const [a, b] = chipsFor({ check: ok({ docker: "usable" }), containersRunning: 1, sessionsRunning: 1 });
    expect(a!.labelKey).toBe("hostsScreen.claude.running.one");
    expect(b!.labelKey).toBe("hostsScreen.docker.running.one");
  });
  test("Claude Code fehlt: gedämpftes Gedankenstrich-Chip", () => {
    const [c] = chipsFor({ check: ok({ claude: false }), sessionsRunning: 0 });
    expect(c).toMatchObject({ kind: "claude", value: "–", dim: true, labelKey: "hostsScreen.claude.missing" });
  });
  test("Docker nicht installiert oder nicht nutzbar: kein Docker-Chip", () => {
    expect(chipsFor({ check: ok(), sessionsRunning: 0 }).map((c) => c.kind)).toEqual(["claude"]);
    expect(chipsFor({ check: ok({ docker: "unusable" }), sessionsRunning: 0 }).map((c) => c.kind)).toEqual(["claude"]);
  });
  test("Docker nutzbar, Container nicht abfragbar: Fragezeichen", () => {
    const chips = chipsFor({ check: ok({ docker: "usable" }), sessionsRunning: 0 });
    expect(chips[1]).toMatchObject({ kind: "docker", value: "?", dim: true });
  });
  test("Host nicht erreichbar oder Prüfung fehlgeschlagen: beide Chips mit Fragezeichen", () => {
    for (const check of [{ connection: "unreachable", hint: "x" } as HostCheck, null]) {
      expect(chipsFor({ check, sessionsRunning: 0 }).map((c) => [c.kind, c.value, c.dim])).toEqual([["claude", "?", true], ["docker", "?", true]]);
    }
  });
  test("Stand der Sessions unbekannt: Fragezeichen statt 0", () => {
    const [c] = chipsFor({ check: ok(), sessionsRunning: undefined });
    expect(c).toMatchObject({ kind: "claude", value: "?", dim: true, labelKey: "hostsScreen.unknownState" });
  });
  test("Arbeitsspeicher in GB gerundet", () => {
    expect(memGb(7933)).toBe(8);
    expect(memGb(3900)).toBe(4);
    expect(memGb(300)).toBe(1);
  });
});

test("ohne lokale Sessions gibt es keinen Claude-Zähler", () => {
  expect(chipsFor({ check: null, noSessions: true }).map((c) => c.kind)).toEqual(["docker"]);
});
