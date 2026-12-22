import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { newSetupCode, setupFailure } from "./setup.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";
import { USERNAME_RULE, upsertUser } from "./users.js";

const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
const PASSWORD = "ein-langes-passwort";

let app: FastifyInstance;
let codeFile: string;

async function start(withUser = false) {
  const db = openDb(":memory:");
  if (withUser) await upsertUser(db, "alice", PASSWORD);
  codeFile = path.join(mkdtempSync(path.join(tmpdir(), "sh-setup-")), "setup-code");
  app = await buildApp({
    db,
    sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() },
    setupCodeFile: codeFile,
  });
  await app.ready();
}

const setup = (payload: object, headers: Record<string, string> = HEADERS) =>
  app.inject({ method: "POST", url: "/api/auth/setup", headers, payload });

afterEach(async () => {
  await app?.close();
});

test("Code: Format und genug Zeichen", () => {
  expect(newSetupCode()).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  expect(newSetupCode()).not.toBe(newSetupCode());
});

test("Ohne Benutzer: Einrichtung nötig, Code liegt in einer Datei (0600)", async () => {
  await start();
  const cfg = await app.inject({ method: "GET", url: "/api/auth/config" });
  expect(cfg.json()).toMatchObject({ setupRequired: true });
  expect(readFileSync(codeFile, "utf8").trim()).toBe(app.setupCode());
  expect(statSync(codeFile).mode & 0o777).toBe(0o600);
});

test("Mit falschem Code geht nichts, mit richtigem wird der Benutzer angelegt und angemeldet", async () => {
  await start();
  const falsch = await setup({ code: "AAAAA-AAAAA", username: "alice", password: PASSWORD });
  expect(falsch.statusCode).toBe(401);
  expect(falsch.json()).toEqual({ error: "The setup code is wrong.", code: "setup.codeWrong" });

  // Schreibweise egal (Kleinbuchstaben, ohne Bindestrich)
  const code = app.setupCode()!;
  const ok = await setup({ code: code.replace("-", "").toLowerCase(), username: "alice", password: PASSWORD });
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toEqual({ username: "alice" });
  const cookie = `sid=${ok.cookies[0]!.value}`;
  const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { ...HEADERS, cookie } });
  expect(me.json()).toEqual({ username: "alice" });

  // Danach gibt es den Weg nicht mehr, die Datei ist weg, der Code ungültig.
  expect(existsSync(codeFile)).toBe(false);
  const spaet = await setup({ code, username: "bob", password: PASSWORD });
  expect(spaet.statusCode).toBe(404);
  expect(spaet.json().code).toBe("common.notFound");
  expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toMatchObject({ setupRequired: false });
  // Anmelden mit dem neuen Passwort geht
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  expect(login.statusCode).toBe(200);
});

test("Ungültiger Name oder zu kurzes Passwort: 400, der Code bleibt gültig", async () => {
  await start();
  const code = app.setupCode()!;
  const name = await setup({ code, username: "a/b", password: PASSWORD });
  expect(name.statusCode).toBe(400);
  expect(name.json().code).toBe("auth.usernameRule");
  const kurz = await setup({ code, username: "alice", password: "kurz" });
  expect(kurz.statusCode).toBe(400);
  expect(kurz.json()).toMatchObject({ code: "auth.passwordTooShort", params: { min: 12 } });
  expect(app.setupCode()).toBe(code);
  expect((await setup({ code, username: "alice", password: PASSWORD })).statusCode).toBe(200);
});

test("Nach 5 falschen Codes sperrt die Adresse, auch der richtige Code hilft dann nicht", async () => {
  await start();
  const code = app.setupCode()!;
  for (let i = 0; i < 5; i++) expect((await setup({ code: "ZZZZZ-ZZZZZ", username: "alice", password: PASSWORD })).statusCode).toBe(401);
  const gesperrt = await setup({ code, username: "alice", password: PASSWORD });
  expect(gesperrt.statusCode).toBe(429);
  expect(gesperrt.json().code).toBe("common.tooManyAttempts");
});

test("setupFailure ordnet Regelverstöße und Unbekanntes je einem Code zu", () => {
  expect(setupFailure(new Error(USERNAME_RULE))).toMatchObject({ code: "auth.usernameRule" });
  expect(setupFailure(new Error("Passwort muss mindestens 12 Zeichen haben."))).toMatchObject({ code: "auth.passwordTooShort", params: { min: 12 } });
  expect(setupFailure(new Error("disk I/O error"))).toMatchObject({ code: "setup.failed" });
  expect(setupFailure("kein Error")).toMatchObject({ code: "setup.failed" });
});

test("Zwei gleichzeitige Einrichtungen mit richtigem Code: nur eine gelingt", async () => {
  await start();
  const code = app.setupCode()!;
  const [a, b] = await Promise.all([
    setup({ code, username: "alice", password: PASSWORD }),
    setup({ code, username: "bob", password: PASSWORD }),
  ]);
  expect([a.statusCode, b.statusCode].sort()).toEqual([200, 401]);
  expect(app.setupCode()).toBeNull();
});

test("Gibt es schon einen Benutzer: 404, keine Code-Datei, Einrichtung nicht nötig", async () => {
  await start(true);
  expect(existsSync(codeFile)).toBe(false);
  expect((await setup({ code: "AAAAA-AAAAA", username: "bob", password: PASSWORD })).statusCode).toBe(404);
  expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toMatchObject({ setupRequired: false });
});

test("Einrichtung verlangt den passenden Origin", async () => {
  await start();
  const res = await setup({ code: app.setupCode()!, username: "alice", password: PASSWORD }, { host: "tmux.test", origin: "http://boese.example" });
  expect(res.statusCode).toBe(403);
});
