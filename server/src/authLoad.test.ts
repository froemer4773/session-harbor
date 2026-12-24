import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Zählt, wie viele Passwortprüfungen gleichzeitig laufen. Das Hashen beim Anlegen bleibt echt.
const state = vi.hoisted(() => ({ running: 0, peak: 0, calls: 0 }));
vi.mock("./password.js", async (orig) => {
  const real = await orig<typeof import("./password.js")>();
  return {
    ...real,
    verifyPassword: async (...a: Parameters<typeof real.verifyPassword>) => {
      state.calls++;
      state.running++;
      state.peak = Math.max(state.peak, state.running);
      await new Promise((r) => setTimeout(r, 30));
      state.running--;
      return real.verifyPassword(...a);
    },
  };
});

import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
let app: FastifyInstance;

beforeEach(async () => {
  state.running = state.peak = state.calls = 0;
  const db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  app = await buildApp({ db, sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() } });
  await app.ready();
});
afterEach(async () => {
  await app.close();
});

const login = (username: string, ip: string, password = "x") =>
  app.inject({ method: "POST", url: "/api/auth/login", headers: { ...HEADERS, "x-forwarded-for": ip }, payload: { username, password } });

test("Login-Flut: höchstens 2 gleichzeitige Passwortprüfungen, höchstens 8 angenommen, Rest 429", async () => {
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => login(`u${i}`, `203.0.113.${i + 1}`)));
  const codes = res.map((r) => r.statusCode);
  expect(state.peak).toBeLessThanOrEqual(2);
  expect(codes.filter((c) => c === 401).length).toBe(8);
  expect(codes.filter((c) => c === 429).length).toBe(12);
  expect(res.find((r) => r.statusCode === 429)!.json().code).toBe("common.tooManyAttempts");
});

test("Zähler je Adresse: 30 Versuche mit wechselnden Namen, der 31. bekommt 429, eine andere Adresse nicht", { timeout: 30_000 }, async () => {
  for (let i = 0; i < 30; i++) expect((await login(`n${i}`, "198.51.100.7")).statusCode, `Versuch ${i}`).toBe(401);
  const gesperrt = await login("n30", "198.51.100.7");
  expect(gesperrt.statusCode).toBe(429);
  expect(gesperrt.json().code).toBe("common.tooManyAttempts");
  expect((await login("n30", "198.51.100.8")).statusCode).toBe(401);
});

test("Zähler je Adresse: ein erfolgreicher Login ändert ihn nicht und die Person kommt nach einer Flut von anderer Adresse hinein", { timeout: 30_000 }, async () => {
  for (let i = 0; i < 30; i++) await login(`n${i}`, "198.51.100.7");
  const ok = await login("alice", "192.0.2.50", PASSWORD);
  expect(ok.statusCode).toBe(200);
});

test("Abgewiesene Anfragen (Limiter voll) zählen nicht als Fehlversuche des Ziels", { timeout: 30_000 }, async () => {
  const res = await Promise.all(Array.from({ length: 30 }, (_, i) => login("alice", `203.0.113.${i + 1}`)));
  expect(res.filter((r) => r.statusCode === 429).length).toBe(22); // nur 8 wurden geprüft
  // Gezählt sind höchstens die 8 geprüften Versuche (Grenze je Name: 20), die Person kommt hinein.
  expect((await login("alice", "192.0.2.50", PASSWORD)).statusCode).toBe(200);
});

test("Zähler je Adresse fasst IPv6 auf das /64-Netz zusammen", { timeout: 30_000 }, async () => {
  for (let i = 0; i < 30; i++) expect((await login(`v${i}`, `2001:db8:0:1::${(i + 1).toString(16)}`)).statusCode, `Versuch ${i}`).toBe(401);
  // Andere Adresse im selben /64: gesperrt. Anderes /64: nicht.
  expect((await login("v30", "2001:db8:0:1:ffff::9")).statusCode).toBe(429);
  expect((await login("v30", "2001:db8:0:2::1")).statusCode).toBe(401);
});
