import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { buildInfo, computeVersion } from "../../scripts/version.mjs";
import { readVersionInfo } from "./versionInfo.js";

const AT = "2026-12-22T12:00:00.000Z";

test("buildInfo: MAJOR.MINOR aus der package.json, PATCH = Anzahl der Commits", () => {
  expect(buildInfo({ base: "1.1.0", count: 57, commit: "abc1234", builtAt: AT })).toEqual({ version: "1.1.57", commit: "abc1234", builtAt: AT });
  expect(buildInfo({ base: "2.0.9", count: 3, commit: "abc1234", builtAt: AT }).version).toBe("2.0.3");
});

test("buildInfo: ohne bekannte Anzahl (kein Git, flacher Klon) gilt -dev, ohne Commit „unknown“", () => {
  expect(buildInfo({ base: "1.1.0", count: null, commit: "abc1234", builtAt: AT })).toEqual({ version: "1.1.0-dev", commit: "abc1234", builtAt: AT });
  expect(buildInfo({ base: "1.1.0", count: 0, commit: "", builtAt: AT })).toMatchObject({ version: "1.1.0-dev", commit: "unknown" });
});

test("computeVersion in einem Ordner ohne Git: -dev statt Fehler", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "session-harbor-ver-"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "3.4.0" }));
  expect(computeVersion(dir)).toMatchObject({ version: "3.4.0-dev", commit: "unknown" });
});

test("readVersionInfo liest version.json, sonst „dev“ (fehlt, kaputt, falsche Form)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "session-harbor-ver-"));
  expect(readVersionInfo(dir)).toEqual({ version: "dev", commit: "unknown", builtAt: "" });
  writeFileSync(path.join(dir, "version.json"), "{kaputt");
  expect(readVersionInfo(dir).version).toBe("dev");
  writeFileSync(path.join(dir, "version.json"), JSON.stringify({ version: 5 }));
  expect(readVersionInfo(dir).version).toBe("dev");
  writeFileSync(path.join(dir, "version.json"), JSON.stringify({ version: "1.1.57", commit: "abc1234", builtAt: AT }));
  expect(readVersionInfo(dir)).toEqual({ version: "1.1.57", commit: "abc1234", builtAt: AT });
});
