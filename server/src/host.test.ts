import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { findInPath, parseLogin, type HostDeps, type Run } from "./host.js";
import { upsertUser } from "./users.js";
import { FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };

let app: FastifyInstance;
let calls: { file: string; args: string[] }[];
let claudeBin: string;
let projectsDir: string;
let tmuxPath: string | undefined;
let behaviour: { tmux: Run; claudeVersion: Run; claudeAuth: Run };

const ok = (stdout: string): Run => async () => ({ stdout });
const fail = (props: object): Run => async () => {
  throw Object.assign(new Error("fehlgeschlagen"), props);
};
const authJson = (extra: object = {}) =>
  JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    loginExpiresAt: "2999-01-01T00:00:00.000Z",
    email: "geheim@example.com",
    orgName: "Geheime Org",
    subscriptionType: "max",
    ...extra,
  });

function tempExecutable(): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "session-harbor-bin-")), "claude");
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

async function start() {
  const db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  const host: HostDeps = {
    run: async (file, args, opts) => {
      calls.push({ file, args });
      if (file === claudeBin && args[0] === "--version") return behaviour.claudeVersion(file, args, opts);
      if (file === claudeBin && args[0] === "auth") return behaviour.claudeAuth(file, args, opts);
      return behaviour.tmux(file, args, opts);
    },
    findExecutable: (name) => (name === "tmux" ? tmuxPath : undefined),
    claudeBin,
    projectsDir,
    user: () => ({ name: "pi", home: "/home/pi" }),
  };
  app = await buildApp({
    db,
    sessions: { tmux: new FakeTmux(), projectsDir, claudeBin, claudeConfigFile: tempClaudeConfig() },
    host,
  });
  await app.ready();
}

beforeEach(async () => {
  calls = [];
  claudeBin = tempExecutable();
  projectsDir = tempProjectsDir();
  tmuxPath = "/usr/bin/tmux";
  behaviour = {
    tmux: ok("tmux 3.8\n"),
    claudeVersion: ok("2.1.353 (Claude Code)\n"),
    claudeAuth: ok(authJson()),
  };
  await start();
  return async () => {
    await app.close();
  };
});

async function host() {
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: HEADERS,
    payload: { username: "alice", password: PASSWORD },
  });
  const res = await app.inject({
    method: "GET",
    url: "/api/host",
    headers: { ...HEADERS, cookie: `sid=${login.cookies[0]!.value}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

test("Host-Anzeige verlangt Anmeldung", async () => {
  const res = await app.inject({ method: "GET", url: "/api/host", headers: HEADERS });
  expect(res.statusCode).toBe(401);
});

test("zeigt tmux, Claude, Login und Benutzer", async () => {
  const info = await host();
  expect(info).toEqual({
    tmux: { installed: true, version: "tmux 3.8", path: "/usr/bin/tmux" },
    claude: { installed: true, version: "2.1.353 (Claude Code)", path: claudeBin },
    login: { state: "angemeldet", expiresAt: "2999-01-01T00:00:00.000Z", expired: false },
    user: { name: "pi", home: "/home/pi", projectsDir, projectsDirExists: true },
  });
});

test("Prozesse werden nur mit Argumentlisten gestartet, nie über eine Shell", async () => {
  await host();
  expect(calls).toEqual(
    expect.arrayContaining([
      { file: "/usr/bin/tmux", args: ["-V"] },
      { file: claudeBin, args: ["--version"] },
      { file: claudeBin, args: ["auth", "status", "--json"] },
    ]),
  );
  expect(calls).toHaveLength(3);
});

test("Aus der Login-Antwort gelangen nur loggedIn und das Ablaufdatum nach außen", async () => {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: HEADERS,
    payload: { username: "alice", password: PASSWORD },
  });
  const out = await app.inject({
    method: "GET",
    url: "/api/host",
    headers: { ...HEADERS, cookie: `sid=${res.cookies[0]!.value}` },
  });
  expect(out.body).not.toMatch(/geheim|Geheime|max|claude\.ai|email|orgName/i);
});

test("fehlendes tmux wird gemeldet", async () => {
  tmuxPath = undefined;
  const info = await host();
  expect(info.tmux).toEqual({ installed: false });
  expect(calls.some((c) => c.args[0] === "-V")).toBe(false);
});

test("fehlendes Claude: nicht installiert, es wird nichts ausgeführt", async () => {
  await app.close();
  claudeBin = path.join(tmpdir(), "gibt-es-nicht", "claude");
  await start();
  const info = await host();
  expect(info.claude).toEqual({ installed: false, path: claudeBin });
  expect(info.login).toEqual({ state: "nicht installiert" });
  expect(calls.filter((c) => c.file === claudeBin)).toEqual([]);
});

test("nicht angemeldet, auch wenn Claude dabei mit Fehlercode endet", async () => {
  behaviour.claudeAuth = fail({ code: 1, stdout: JSON.stringify({ loggedIn: false }) });
  expect((await host()).login).toEqual({ state: "nicht angemeldet" });
});

test("abgelaufenes Login wird als abgelaufen markiert", async () => {
  behaviour.claudeAuth = ok(authJson({ loginExpiresAt: "2020-01-01T00:00:00.000Z" }));
  expect((await host()).login).toEqual({
    state: "angemeldet",
    expiresAt: "2020-01-01T00:00:00.000Z",
    expired: true,
  });
});

test("angemeldet ohne brauchbares Ablaufdatum zeigt kein Datum", async () => {
  behaviour.claudeAuth = ok(authJson({ loginExpiresAt: "irgendwann" }));
  expect((await host()).login).toEqual({ state: "angemeldet" });
});

test("unbrauchbare Antworten ergeben nicht prüfbar", async () => {
  for (const claudeAuth of [
    ok("das ist kein json"),
    ok("{}"),
    ok(JSON.stringify({ loggedIn: "ja" })),
    ok("[]"),
    ok(""),
    fail({ code: 1 }),
    fail({ killed: true, signal: "SIGTERM" }),
  ]) {
    await app.close();
    behaviour.claudeAuth = claudeAuth;
    await start();
    expect((await host()).login.state).toBe("nicht prüfbar");
  }
});

test("Zeitüberschreitung wird als Hinweis benannt", async () => {
  behaviour.claudeAuth = fail({ killed: true, signal: "SIGTERM" });
  const login = (await host()).login;
  expect(login).toEqual({ state: "nicht prüfbar", hintCode: "queryTimeout", hint: "Timeout while querying." });
});

test("fehlgeschlagene Abfrage und unerwartete Antwort haben je einen hintCode", async () => {
  behaviour.claudeAuth = fail({ code: 1 });
  expect((await host()).login).toEqual({ state: "nicht prüfbar", hintCode: "queryFailed", hint: "The query failed." });
  expect(parseLogin("kein json")).toEqual({ state: "nicht prüfbar", hintCode: "claudeUnexpected", hint: "Unexpected response from Claude." });
  expect(parseLogin(JSON.stringify({ loggedIn: "ja" }))).toEqual({ state: "nicht prüfbar", hintCode: "claudeUnexpected", hint: "Unexpected response from Claude." });
});

test("fehlschlagende Versionsabfrage macht die Installation nicht ungültig", async () => {
  behaviour.tmux = fail({ code: 1 });
  behaviour.claudeVersion = fail({ code: 1 });
  const info = await host();
  expect(info.tmux).toEqual({ installed: true, path: "/usr/bin/tmux" });
  expect(info.claude).toEqual({ installed: true, path: claudeBin });
});

test("gleichzeitige und schnell aufeinanderfolgende Anfragen teilen sich eine Abfrage", async () => {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: HEADERS,
    payload: { username: "alice", password: PASSWORD },
  });
  const headers = { ...HEADERS, cookie: `sid=${res.cookies[0]!.value}` };
  await Promise.all([1, 2, 3].map(() => app.inject({ method: "GET", url: "/api/host", headers })));
  await app.inject({ method: "GET", url: "/api/host", headers });
  expect(calls).toHaveLength(3);
});

test("findInPath findet ausführbare Dateien und sonst nichts", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "session-harbor-path-"));
  const file = path.join(dir, "mein-tool");
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  expect(findInPath("mein-tool", ["/gibt/es/nicht", dir].join(path.delimiter))).toBe(file);
  expect(findInPath("anderes-tool", dir)).toBeUndefined();
  expect(findInPath("mein-tool", "")).toBeUndefined();
});
