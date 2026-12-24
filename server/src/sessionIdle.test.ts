import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let app: FastifyInstance;
let db: DatabaseSync;
let cookie: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
  db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  app = await buildApp({ db, sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() } });
  await app.ready();
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  cookie = `sid=${res.cookies[0]!.value}`;
});
afterEach(async () => {
  await app.close();
  vi.useRealTimers();
});

const me = async () => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode;
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const lastSeen = () => (db.prepare("SELECT last_seen FROM sessions").get() as { last_seen: number | null }).last_seen;

test("Leerlauf: knapp unter 7 Tagen ohne Anfrage gilt, knapp darüber nicht", async () => {
  advance(6 * DAY + 23 * HOUR);
  expect(await me()).toBe(200);
});

test("Leerlauf: über 7 Tage ohne Anfrage ist die Sitzung ungültig", async () => {
  advance(7 * DAY + HOUR);
  expect(await me()).toBe(401);
});

test("Absolute Grenze: auch bei täglicher Nutzung endet die Sitzung nach 14 Tagen", async () => {
  for (let d = 0; d < 13; d++) {
    advance(DAY);
    expect(await me(), `Tag ${d + 1}`).toBe(200);
  }
  advance(DAY + MIN);
  expect(await me()).toBe(401);
});

test("last_seen wird höchstens alle 5 Minuten fortgeschrieben", async () => {
  advance(10 * MIN);
  expect(await me()).toBe(200);
  const first = lastSeen();
  advance(MIN);
  expect(await me()).toBe(200);
  expect(lastSeen()).toBe(first);
  advance(6 * MIN);
  expect(await me()).toBe(200);
  expect(lastSeen()).toBeGreaterThan(first!);
});

test("Eine Zeile ohne last_seen (Bestand) zählt ab der Anmeldung und bleibt gültig", async () => {
  db.prepare("UPDATE sessions SET last_seen = NULL").run();
  advance(2 * DAY);
  expect(await me()).toBe(200);
  advance(7 * DAY + HOUR);
  expect(await me()).toBe(401);
});

test("sessionValid (offenes Terminal) hält die Sitzung am Leben, auch ohne HTTP-Anfragen", async () => {
  const req = { cookies: { sid: cookie.slice(4) } } as never;
  // Nach 6 und 12 Tagen (ohne sessionValid wäre die Sitzung nach 7 Tagen im Leerlauf abgelaufen).
  for (let i = 0; i < 2; i++) {
    advance(6 * DAY);
    expect(app.sessionValid(req), `Runde ${i}`).toBe(true);
  }
  // 18 Tage sind über der absoluten Grenze von 14 Tagen.
  advance(6 * DAY);
  expect(app.sessionValid(req)).toBe(false);
});
