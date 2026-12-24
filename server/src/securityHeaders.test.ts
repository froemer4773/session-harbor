import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { cspMode } from "./securityHeaders.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(cspModeValue?: string, extra?: (a: FastifyInstance) => void): Promise<FastifyInstance> {
  const db = openDb(":memory:");
  await upsertUser(db, "alice", "ein-langes-passwort");
  app = await buildApp({
    db,
    cspMode: cspModeValue,
    sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() },
  });
  extra?.(app);
  await app.ready();
  return app;
}

test("cspMode: nur report-only und off sind gültig, alles andere ist enforce", () => {
  expect(cspMode("report-only")).toBe("report-only");
  expect(cspMode("off")).toBe("off");
  for (const v of [undefined, "", "enforce", "kaputt", "OFF "]) expect(cspMode(v), String(v)).toBe("enforce");
});

test("Antworten tragen die festen Kopfzeilen und die CSP; /api/ ist no-store", async () => {
  const a = await start();
  const res = await a.inject({ method: "GET", url: "/api/health" });
  expect(res.headers["x-content-type-options"]).toBe("nosniff");
  expect(res.headers["x-frame-options"]).toBe("DENY");
  expect(res.headers["referrer-policy"]).toBe("no-referrer");
  expect(res.headers["cache-control"]).toBe("no-store");
  const csp = String(res.headers["content-security-policy"]);
  for (const part of ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) expect(csp).toContain(part);
  expect(res.headers["content-security-policy-report-only"]).toBeUndefined();
});

test("Auch Fehlerantworten (404, 401) tragen die Kopfzeilen", async () => {
  const a = await start();
  const nf = await a.inject({ method: "GET", url: "/gibt-es-nicht" });
  expect(nf.statusCode).toBe(404);
  expect(nf.headers["x-frame-options"]).toBe("DENY");
  expect(nf.headers["content-security-policy"]).toBeDefined();
  expect(nf.headers["cache-control"]).toBeUndefined(); // nur unter /api/
  const bad = await a.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: "falsch" } });
  expect(bad.statusCode).toBe(401);
  expect(bad.headers["x-content-type-options"]).toBe("nosniff");
  expect(bad.headers["cache-control"]).toBe("no-store");
});

test("Was eine Route selbst setzt, bleibt unverändert", async () => {
  const a = await start(undefined, (x) =>
    x.get("/api/test-eigen", async (_req, reply) => reply.header("cache-control", "private, max-age=5").header("x-frame-options", "SAMEORIGIN").send({ ok: true })),
  );
  // Ohne Anmeldung gibt es 401; die eigene Route liegt unter /api/ und braucht eine Sitzung.
  const login = await a.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: "ein-langes-passwort" } });
  const res = await a.inject({ method: "GET", url: "/api/test-eigen", headers: { cookie: `sid=${login.cookies[0]!.value}` } });
  expect(res.statusCode).toBe(200);
  expect(res.headers["cache-control"]).toBe("private, max-age=5");
  expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
});

test("CSP_MODE=report-only setzt nur die Report-Only-Kopfzeile", async () => {
  const a = await start("report-only");
  const res = await a.inject({ method: "GET", url: "/api/health" });
  expect(res.headers["content-security-policy"]).toBeUndefined();
  expect(String(res.headers["content-security-policy-report-only"])).toContain("default-src 'self'");
  expect(res.headers["x-frame-options"]).toBe("DENY");
});

test("CSP_MODE=off lässt die CSP weg, die übrigen Kopfzeilen bleiben", async () => {
  const a = await start("off");
  const res = await a.inject({ method: "GET", url: "/api/health" });
  expect(res.headers["content-security-policy"]).toBeUndefined();
  expect(res.headers["content-security-policy-report-only"]).toBeUndefined();
  expect(res.headers["x-content-type-options"]).toBe("nosniff");
  expect(res.headers["referrer-policy"]).toBe("no-referrer");
});
