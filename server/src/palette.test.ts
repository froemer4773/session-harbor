import { beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { cleanEntry, LABEL_MAX, PALETTE_MAX, TEXT_MAX } from "./palette.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };

let app: FastifyInstance;
let db: ReturnType<typeof openDb>;

beforeEach(async () => {
  db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  await upsertUser(db, "bob", PASSWORD);
  app = await buildApp({
    db,
    sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig(), listCacheMs: 0 },
  });
  await app.ready();
  return async () => {
    await app.close();
  };
});

async function login(username: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username, password: PASSWORD } });
  return `sid=${res.cookies[0]!.value}`;
}
const get = (c: string) => app.inject({ method: "GET", url: "/api/palette", headers: { ...HEADERS, cookie: c } });
const put = (c: string, payload: object) => app.inject({ method: "PUT", url: "/api/palette", headers: { ...HEADERS, cookie: c }, payload });

test("cleanEntry kürzt die Beschriftung, vereinheitlicht Zeilenumbrüche und lehnt Steuerzeichen ab", () => {
  expect(cleanEntry({ label: "  Skill  ", text: "a\r\nb", send: false })).toEqual({ label: "Skill", text: "a\nb", send: false });
  expect(cleanEntry({ label: "", text: "x", send: false })).toBeUndefined();
  expect(cleanEntry({ label: "x", text: "   ", send: false })).toBeUndefined();
  expect(cleanEntry({ label: "x", text: "a\x1b[31mb", send: false })).toBeUndefined();
  expect(cleanEntry({ label: "a\nb", text: "x", send: false })).toBeUndefined();
  expect(cleanEntry({ label: "x".repeat(LABEL_MAX + 1), text: "x", send: false })).toBeUndefined();
  expect(cleanEntry({ label: "x", text: "x".repeat(TEXT_MAX + 1), send: false })).toBeUndefined();
  expect(cleanEntry({ label: "x", text: "a\tb\nc", send: true })).toEqual({ label: "x", text: "a\tb\nc", send: true });
});

test("Palette verlangt eine Anmeldung", async () => {
  expect((await app.inject({ method: "GET", url: "/api/palette", headers: HEADERS })).statusCode).toBe(401);
  expect((await app.inject({ method: "PUT", url: "/api/palette", headers: HEADERS, payload: { entries: [] } })).statusCode).toBe(401);
});

test("Palette ist anfangs leer, speichert in Reihenfolge und ersetzt die Liste", async () => {
  const c = await login("alice");
  expect((await get(c)).json()).toEqual({ entries: [] });
  const first = [
    { label: "Skill A", text: "/plugin install a", send: false },
    { label: "Skill B", text: "mehr\nzeilen", send: true },
  ];
  const res = await put(c, { entries: first });
  expect(res.statusCode).toBe(200);
  expect((await get(c)).json()).toEqual({ entries: first });
  await put(c, { entries: [first[1]] });
  expect((await get(c)).json()).toEqual({ entries: [first[1]] });
  await put(c, { entries: [] });
  expect((await get(c)).json()).toEqual({ entries: [] });
});

test("Jeder Benutzer sieht und ändert nur seine eigene Palette", async () => {
  const a = await login("alice");
  const b = await login("bob");
  await put(a, { entries: [{ label: "A", text: "x", send: false }] });
  expect((await get(b)).json()).toEqual({ entries: [] });
  await put(b, { entries: [{ label: "B", text: "y", send: true }] });
  expect((await get(a)).json()).toEqual({ entries: [{ label: "A", text: "x", send: false }] });
});

test("Ungültige Einträge werden mit Code und Nummer abgelehnt, die alte Liste bleibt", async () => {
  const c = await login("alice");
  await put(c, { entries: [{ label: "A", text: "x", send: false }] });
  const res = await put(c, { entries: [{ label: "ok", text: "x", send: false }, { label: "", text: "x", send: false }] });
  expect(res.statusCode).toBe(400);
  expect(res.json()).toMatchObject({ code: "palette.invalid", params: { n: 2 } });
  expect((await get(c)).json()).toEqual({ entries: [{ label: "A", text: "x", send: false }] });
});

test("Mehr als die erlaubte Zahl Einträge werden abgelehnt, unbekannte Felder nicht gespeichert", async () => {
  const c = await login("alice");
  const many = Array.from({ length: PALETTE_MAX + 1 }, (_, i) => ({ label: `E${i}`, text: "x", send: false }));
  expect((await put(c, { entries: many })).statusCode).toBe(400);
  // Fastify entfernt unbekannte Felder still: sie werden nicht gespeichert.
  await put(c, { entries: [{ label: "A", text: "x", send: false, extra: 1 }] });
  expect((await get(c)).json()).toEqual({ entries: [{ label: "A", text: "x", send: false }] });
  expect((await put(c, { entries: Array.from({ length: PALETTE_MAX }, (_, i) => ({ label: `E${i}`, text: "x", send: false })) })).statusCode).toBe(200);
});
