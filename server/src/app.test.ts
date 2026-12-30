import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { autostartAll } from "./tmuxSessions.js";
import { FakePty, FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";
import { trustFolder } from "./trust.js";
import { setSessionCheckMs } from "./ptyBridge.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };

let app: FastifyInstance;
let tmux: FakeTmux;
let projectsDir: string;
let claudeConfigFile: string;
let ptys: FakePty[];

beforeEach(async () => {
  const db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  tmux = new FakeTmux();
  projectsDir = tempProjectsDir();
  claudeConfigFile = tempClaudeConfig();
  ptys = [];
  app = await buildApp({
    db,
    sessions: { tmux, projectsDir, claudeBin: "/opt/claude", claudeConfigFile },
    maxTerminals: 2,
    maxShells: 1,
    shell: { file: "/bin/testsh", args: ["-l"], cwd: "/home/test" },
    spawnPty: async (file, args, size) => {
      const p = new FakePty(file, args, size);
      ptys.push(p);
      return p;
    },
  });
  await app.ready();
  return async () => {
    await app.close();
  };
});

async function login(password = PASSWORD, headers: Record<string, string> = HEADERS) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers,
    payload: { username: "alice", password },
  });
}

async function loginCookie(): Promise<string> {
  const res = await login();
  expect(res.statusCode).toBe(200);
  return `sid=${res.cookies[0]!.value}`;
}

test("Health ist ohne Anmeldung erreichbar", async () => {
  const res = await app.inject({ method: "GET", url: "/api/health" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: "ok" });
});

test("Geschützte Schnittstellen verlangen Anmeldung", async () => {
  for (const url of ["/api/auth/me", "/api/sessions/1/terminal", "/api/gibt-es-nicht"]) {
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode, url).toBe(401);
    expect(res.json(), url).toEqual({ error: "Not signed in.", code: "common.unauthorized" });
  }
});

test("Prozent-kodierte Pfade umgehen die Anmeldung nicht", async () => {
  for (const url of ["/%61pi/sessions", "/ap%69/hosts", "/api/%73essions", "/%61pi/host", "/%61pi/config/export", "/api%2Fsessions"]) {
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode, url).toBe(401);
  }
  const post = await app.inject({ method: "POST", url: "/%61pi/sessions", headers: { host: "tmux.test", origin: "http://evil.test" }, payload: { name: "x" } });
  expect(post.statusCode).toBe(403);
  expect(post.json().code).toBe("common.origin");
  // Eine kaputte Adresse weist schon Fastify selbst ab (FST_ERR_BAD_URL), noch vor unseren Hooks.
  expect((await app.inject({ method: "GET", url: "/api/%zz" })).statusCode).toBe(400);
});

test("Anmeldung: gleichzeitige Fehlversuche überschreiten die Sperre nicht, auch nicht mit wechselnder Adresse", async () => {
  const tries = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      app.inject({ method: "POST", url: "/api/auth/login", headers: { ...HEADERS, "x-forwarded-for": `203.0.113.${i}` }, payload: { username: "alice", password: "falsch-" + i } }),
    ),
  );
  const codes = tries.map((r) => r.statusCode);
  // Die Prüfung ist begrenzt: nur ein Teil wird geprüft (401), der Rest abgewiesen (429) und nicht mitgezählt.
  expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(20);
  expect(codes).toContain(429);
  // Weitere Versuche von neuen Adressen: insgesamt höchstens 20 geprüfte Fehlversuche, dann Sperre je Benutzername.
  let geprueft = codes.filter((c) => c === 401).length;
  for (let i = 0; i < 30; i++) {
    const r = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...HEADERS, "x-forwarded-for": `198.51.100.${i + 1}` }, payload: { username: "alice", password: "falsch" } });
    if (r.statusCode === 401) geprueft++;
  }
  expect(geprueft).toBeLessThanOrEqual(20);
  const gesperrt = await login(PASSWORD);
  expect(gesperrt.statusCode).toBe(429);
  expect(gesperrt.json().code).toBe("common.tooManyAttempts");
});

test("Login, Sitzung und Logout", async () => {
  const cookie = await loginCookie();
  const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
  expect(me.json()).toEqual({ username: "alice" });

  const out = await app.inject({
    method: "POST",
    url: "/api/auth/logout",
    headers: { ...HEADERS, cookie },
  });
  expect(out.statusCode).toBe(200);

  const after = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
  expect(after.statusCode).toBe(401);
});

test("Cookie ist HttpOnly und SameSite=Strict", async () => {
  const res = await login();
  const c = res.cookies[0]!;
  expect(c.httpOnly).toBe(true);
  expect(c.sameSite).toBe("Strict");
});

test("Falsches Passwort und unbekannter Benutzer: 401", async () => {
  const falsch = await login("falsch");
  expect(falsch.statusCode).toBe(401);
  expect(falsch.json()).toEqual({ error: "Wrong username or password.", code: "auth.badCredentials" });
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: HEADERS,
    payload: { username: "niemand", password: PASSWORD },
  });
  expect(res.statusCode).toBe(401);
  expect(res.json().code).toBe("auth.badCredentials");
});

test("Login ohne passenden Origin: 403", async () => {
  expect((await login(PASSWORD, { host: "tmux.test" })).statusCode).toBe(403);
  expect(
    (await login(PASSWORD, { host: "tmux.test", origin: "http://boese.example" })).statusCode,
  ).toBe(403);
});

test("Ungültige Eingaben werden abgelehnt", async () => {
  for (const payload of [
    { username: "alice" },
    { username: "a".repeat(65), password: "x" },
    { username: "alice", password: "x".repeat(257) },
  ]) {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: HEADERS,
      payload,
    });
    expect(res.statusCode, JSON.stringify(payload)).toBe(400);
  }
});

test("Nach 5 Fehlversuchen wird gesperrt", async () => {
  for (let i = 0; i < 5; i++) expect((await login("falsch")).statusCode).toBe(401);
  expect((await login("falsch")).statusCode).toBe(429);
  expect((await login()).statusCode).toBe(429);
});

// --- Session-Verwaltung ---

async function api(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, cookie: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: { ...HEADERS, cookie },
    ...(payload ? { payload } : {}),
  });
}

test("Session-Schnittstellen verlangen Anmeldung", async () => {
  for (const [method, url] of [
    ["GET", "/api/sessions"],
    ["POST", "/api/sessions"],
    ["POST", "/api/sessions/1/stop"],
    ["DELETE", "/api/sessions/1"],
  ] as const) {
    const res = await app.inject({ method, url, headers: HEADERS });
    expect(res.statusCode, `${method} ${url}`).toBe(401);
  }
});

test("Session anlegen startet claude mit --remote-control im Projektordner", async () => {
  const cookie = await loginCookie();
  const res = await api("POST", "/api/sessions", cookie, { name: "projekt-a" });
  expect(res.statusCode).toBe(201);
  expect(res.json()).toMatchObject({ name: "projekt-a", status: "läuft", autostart: true, resume: true });

  expect(tmux.starts).toHaveLength(1);
  expect(tmux.starts[0]).toEqual({
    name: "projekt-a",
    cwd: path.join(projectsDir, "projekt-a"),
    argv: ["/opt/claude", "--remote-control", "projekt-a"],
  });
  expect(existsSync(path.join(projectsDir, "projekt-a"))).toBe(true);
});

test("Neustart nutzt --continue, wenn Fortsetzen gewählt ist", async () => {
  const cookie = await loginCookie();
  const created = (await api("POST", "/api/sessions", cookie, { name: "a", resume: true })).json();
  const plain = (await api("POST", "/api/sessions", cookie, { name: "b", resume: false })).json();

  await api("POST", `/api/sessions/${created.id}/restart`, cookie);
  await api("POST", `/api/sessions/${plain.id}/restart`, cookie);

  const last = (name: string) => tmux.starts.filter((s) => s.name === name).at(-1)!.argv;
  expect(last("a")).toEqual(["/opt/claude", "--remote-control", "a", "--continue"]);
  expect(last("b")).toEqual(["/opt/claude", "--remote-control", "b"]);
});

test("Stoppen, Starten und Liste mit Status", async () => {
  const cookie = await loginCookie();
  const { id } = (await api("POST", "/api/sessions", cookie, { name: "s1" })).json();

  expect((await api("POST", `/api/sessions/${id}/stop`, cookie)).json().status).toBe("beendet");
  expect((await api("GET", "/api/sessions", cookie)).json()[0].status).toBe("beendet");
  expect((await api("POST", `/api/sessions/${id}/start`, cookie)).json().status).toBe("läuft");
  const again = await api("POST", `/api/sessions/${id}/start`, cookie);
  expect(again.statusCode).toBe(409);
  expect(again.json().code).toBe("sessions.alreadyRunning");
});

test("Löschen beendet die Session und behält den Ordner", async () => {
  const cookie = await loginCookie();
  const { id } = (await api("POST", "/api/sessions", cookie, { name: "weg" })).json();
  expect((await api("DELETE", `/api/sessions/${id}`, cookie)).statusCode).toBe(204);
  expect(tmux.killed).toEqual(["weg"]);
  expect((await api("GET", "/api/sessions", cookie)).json()).toEqual([]);
  expect(existsSync(path.join(projectsDir, "weg"))).toBe(true);
});

test("Namen: Duplikate und fremde tmux-Sessions werden nicht angefasst", async () => {
  const cookie = await loginCookie();
  tmux.names.add("fremdprojekt");
  const fremd = await api("POST", "/api/sessions", cookie, { name: "fremdprojekt" });
  expect(fremd.statusCode).toBe(409);
  expect(tmux.killed).toEqual([]);
  expect((await api("GET", "/api/sessions", cookie)).json()).toEqual([]);

  expect((await api("POST", "/api/sessions", cookie, { name: "neu" })).statusCode).toBe(201);
  const dup = await api("POST", "/api/sessions", cookie, { name: "NEU" });
  expect(dup.statusCode).toBe(409);
  expect(dup.json().code).toBe("sessions.nameTaken");
});

test("Ungültige Namen und Ordner werden abgelehnt", async () => {
  const cookie = await loginCookie();
  for (const payload of [
    { name: "../etc" },
    { name: "a b" },
    { name: "a;rm" },
    { name: "-x" },
    { name: "a.b" },
    { name: "" },
    { name: "ok", folder: "../../root" },
    { name: "ok", folder: "/etc" },
  ]) {
    const res = await api("POST", "/api/sessions", cookie, payload);
    expect(res.statusCode, JSON.stringify(payload)).toBe(400);
  }
  expect(tmux.starts).toEqual([]);
});

test("Unbekannte Session: 404", async () => {
  const cookie = await loginCookie();
  const res = await api("POST", "/api/sessions/999/stop", cookie);
  expect(res.statusCode).toBe(404);
  expect(res.json().code).toBe("sessions.notFound");
});

test("Name läuft schon in tmux → 409 sessions.nameRunningInTmux", async () => {
  const cookie = await loginCookie();
  tmux.names.add("fremd");
  const res = await api("POST", "/api/sessions", cookie, { name: "fremd" });
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("sessions.nameRunningInTmux");
});

test("Start schlägt fehl → 500 sessions.startFailed, Eintrag wird entfernt", async () => {
  const cookie = await loginCookie();
  tmux.start = async () => {
    throw new Error("kaputt");
  };
  const res = await api("POST", "/api/sessions", cookie, { name: "kaputt" });
  expect(res.statusCode).toBe(500);
  expect(res.json().code).toBe("sessions.startFailed");
  expect(((await api("GET", "/api/sessions", cookie)).json() as unknown[]).length).toBe(0);
});

test("Unbekannter Host bei Session und Sicherung → 404 hosts.notFound", async () => {
  const cookie = await loginCookie();
  const a = await api("POST", "/api/sessions", cookie, { name: "x", hostId: "99" });
  expect(a.statusCode).toBe(404);
  expect(a.json().code).toBe("hosts.notFound");
  const b = await api("GET", "/api/config/export?host=99", cookie);
  expect(b.statusCode).toBe(404);
  expect(b.json().code).toBe("hosts.notFound");
  const c = await api("POST", "/api/config/import?host=99", cookie, { format: "tmux-manager-config", version: 1, sessions: [] });
  expect(c.statusCode).toBe(404);
  expect(c.json().code).toBe("hosts.notFound");
});

test("Autostart legt nur fehlende Autostart-Sessions an", async () => {
  const db = openDb(":memory:");
  const t = new FakeTmux();
  const cfg = {
    tmux: t,
    projectsDir: tempProjectsDir(),
    claudeBin: "/opt/claude",
    claudeConfigFile: tempClaudeConfig(),
  };
  const now = Date.now();
  const ins = db.prepare(
    "INSERT INTO tmux_sessions (name, folder, autostart, resume, started_before, created_at) VALUES (?,?,?,?,?,?)",
  );
  ins.run("auto-neu", "auto-neu", 1, 1, 1, now);
  ins.run("auto-laeuft", "auto-laeuft", 1, 1, 1, now);
  ins.run("manuell", "manuell", 0, 1, 1, now);
  t.names.add("auto-laeuft");

  await autostartAll(db, cfg, { info() {}, error() {} } as never);

  expect(t.starts.map((s) => s.name)).toEqual(["auto-neu"]);
  expect(t.starts[0]!.argv).toEqual(["/opt/claude", "--remote-control", "auto-neu", "--continue"]);
});

test("Autostart: fehlendes tmux bricht den Start der App nicht ab", async () => {
  const db = openDb(":memory:");
  const t = new FakeTmux();
  t.listNames = async () => {
    throw Object.assign(new Error("spawn tmux ENOENT"), { code: "ENOENT" });
  };
  const cfg = {
    tmux: t,
    projectsDir: tempProjectsDir(),
    claudeBin: "/opt/claude",
    claudeConfigFile: tempClaudeConfig(),
  };
  db.prepare(
    "INSERT INTO tmux_sessions (name, folder, autostart, resume, started_before, created_at) VALUES (?,?,?,?,?,?)",
  ).run("auto", "auto", 1, 1, 1, Date.now());
  const errors: unknown[][] = [];

  await expect(
    autostartAll(db, cfg, { info() {}, error: (...a: unknown[]) => errors.push(a) } as never),
  ).resolves.toBeUndefined();

  expect(t.starts).toEqual([]);
  expect(errors).toHaveLength(1);
  expect(String(errors[0]![1])).toContain("tmux");
});

test("Autostart: ein fehlgeschlagener Start hält die übrigen Sessions nicht auf", async () => {
  const db = openDb(":memory:");
  const t = new FakeTmux();
  const realStart = t.start.bind(t);
  t.start = async (name, cwd, argv) => {
    if (name === "kaputt") throw new Error("tmux kaputt");
    return realStart(name, cwd, argv);
  };
  const cfg = {
    tmux: t,
    projectsDir: tempProjectsDir(),
    claudeBin: "/opt/claude",
    claudeConfigFile: tempClaudeConfig(),
  };
  const ins = db.prepare(
    "INSERT INTO tmux_sessions (name, folder, autostart, resume, started_before, created_at) VALUES (?,?,?,?,?,?)",
  );
  ins.run("kaputt", "kaputt", 1, 1, 1, Date.now());
  ins.run("zweite", "zweite", 1, 1, 1, Date.now());
  const errors: unknown[][] = [];

  await autostartAll(db, cfg, { info() {}, error: (...a: unknown[]) => errors.push(a) } as never);

  expect(t.starts.map((s) => s.name)).toEqual(["zweite"]);
  expect(errors).toHaveLength(1);
});

// --- Vertrauen für neue Ordner ---

const readConfig = () => JSON.parse(readFileSync(claudeConfigFile, "utf8"));

test("Neuer Ordner wird als vertraut eingetragen, Rest der Konfiguration bleibt", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "frisch" });
  const cfg = readConfig();
  expect(cfg.numStartups).toBe(7);
  expect(cfg.projects[path.join(projectsDir, "frisch")]).toEqual({ hasTrustDialogAccepted: true });
});

test("Bestehender Ordner wird nicht automatisch als vertraut eingetragen", async () => {
  const cookie = await loginCookie();
  mkdirSync(path.join(projectsDir, "geklont"));
  const res = await api("POST", "/api/sessions", cookie, { name: "geklont" });
  expect(res.statusCode).toBe(201);
  expect(readConfig().projects).toEqual({});
});

test("Vorhandenes Projekt übernehmen: Ordner bleibt unberührt, erster Start mit --continue", async () => {
  const cookie = await loginCookie();
  const dir = path.join(projectsDir, "bestand");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "wichtig.txt"), "nicht anfassen");
  const res = await api("POST", "/api/sessions", cookie, { name: "bestand", continueExisting: true, folderMustExist: true });
  expect(res.statusCode).toBe(201);
  expect(tmux.starts[0]!.argv).toEqual(["/opt/claude", "--remote-control", "bestand", "--continue"]);
  expect(tmux.starts[0]!.cwd).toBe(dir);
  expect(readFileSync(path.join(dir, "wichtig.txt"), "utf8")).toBe("nicht anfassen");
  expect(readdirSync(dir)).toEqual(["wichtig.txt"]);
  // Vertrauen wird für bestehende Ordner nie von der App eingetragen.
  expect(readConfig().projects).toEqual({});
});

test("Ohne das Häkchen startet die erste Session ohne --continue", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "normal" });
  expect(tmux.starts[0]!.argv).toEqual(["/opt/claude", "--remote-control", "normal"]);
});

test("Ordner muss schon existieren: fehlender Ordner → 409, nichts wird angelegt", async () => {
  const cookie = await loginCookie();
  const res = await api("POST", "/api/sessions", cookie, { name: "tippfehler", folderMustExist: true });
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("sessions.folderMissing");
  expect(res.json().params).toEqual({ folder: "tippfehler" });
  expect(existsSync(path.join(projectsDir, "tippfehler"))).toBe(false);
  expect(tmux.starts).toHaveLength(0);
  expect(((await api("GET", "/api/sessions", cookie)).json() as unknown[]).length).toBe(0);
});

test("Neustart trägt kein Vertrauen nach", async () => {
  const cookie = await loginCookie();
  const { id } = (await api("POST", "/api/sessions", cookie, { name: "r" })).json();
  writeFileSync(claudeConfigFile, JSON.stringify({ projects: {} }));
  await api("POST", `/api/sessions/${id}/restart`, cookie);
  expect(readConfig().projects).toEqual({});
});

test("Fehlende oder kaputte Konfiguration verhindert den Start nicht", async () => {
  const cookie = await loginCookie();
  writeFileSync(claudeConfigFile, "{ kaputt");
  const res = await api("POST", "/api/sessions", cookie, { name: "trotzdem" });
  expect(res.statusCode).toBe(201);
  expect(tmux.names.has("trotzdem")).toBe(true);
  expect(readFileSync(claudeConfigFile, "utf8")).toBe("{ kaputt");
});

test("trustFolder: ergänzt vorhandenen Eintrag, ändert andere Felder nicht", () => {
  const file = tempClaudeConfig({
    projects: { "/x": { allowedTools: ["a"], hasTrustDialogAccepted: false }, "/y": { z: 1 } },
    oauth: "geheim",
  });
  trustFolder(file, "/x");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    projects: { "/x": { allowedTools: ["a"], hasTrustDialogAccepted: true }, "/y": { z: 1 } },
    oauth: "geheim",
  });
});

test("trustFolder: unerwartete Form wird abgelehnt und nicht überschrieben", () => {
  for (const content of [[], { projects: [] }, { projects: { "/x": "text" } }]) {
    const file = tempClaudeConfig(content);
    const before = readFileSync(file, "utf8");
    expect(() => trustFolder(file, "/x")).toThrow();
    expect(readFileSync(file, "utf8")).toBe(before);
  }
});

test.skipIf(process.platform === "win32")("trustFolder: behält die Dateirechte", () => {
  const file = tempClaudeConfig();
  chmodSync(file, 0o600);
  trustFolder(file, "/x");
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

// --- Web-Terminal ---

async function until(cond: () => boolean, ms = 1500) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("Bedingung nicht rechtzeitig erfüllt");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function openTerminal(id: number, cookie: string, query = "") {
  const messages: string[] = [];
  let closeInfo: { code: number; reason: string } | undefined;
  const ws = await app.injectWS(
    `/api/sessions/${id}/terminal${query}`,
    { headers: { ...HEADERS, cookie } },
    {
      onInit(w) {
        w.on("message", (d) => messages.push(d.toString()));
        w.on("close", (code, reason) => (closeInfo = { code, reason: reason.toString() }));
      },
    },
  );
  return { ws, messages, closed: () => closeInfo };
}

async function runningSession(cookie: string, name = "term"): Promise<number> {
  return (await api("POST", "/api/sessions", cookie, { name })).json().id;
}

test("Terminal ohne Sitzung oder mit fremdem Origin wird abgelehnt", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  await expect(app.injectWS(`/api/sessions/${id}/terminal`, { headers: HEADERS })).rejects.toThrow();
  await expect(
    app.injectWS(`/api/sessions/${id}/terminal`, {
      headers: { host: "tmux.test", origin: "http://boese.example", cookie },
    }),
  ).rejects.toThrow();
  expect(ptys).toHaveLength(0);
});

test("Terminal: bei gleichzeitigem Aufbau gilt die Obergrenze auch während des Wartens auf tmux", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const echt = tmux.listNames.bind(tmux);
  tmux.listNames = async () => {
    await new Promise((r) => setTimeout(r, 50));
    return echt();
  };
  const alle = await Promise.all(Array.from({ length: 6 }, () => openTerminal(id, cookie)));
  await until(() => alle.filter((t) => t.closed()).length === 4);
  await until(() => ptys.length === 2);
  await new Promise((r) => setTimeout(r, 100)); // nachzügler würden jetzt noch starten
  expect(ptys).toHaveLength(2); // maxTerminals: 2
  expect(alle.filter((t) => t.closed()).every((t) => t.closed()!.code === 4429)).toBe(true);
});

test("Terminal: Zähler geht nach Abbruch zurück, auch wenn tmux beim Prüfen ausfällt", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const echt = tmux.listNames.bind(tmux);
  tmux.listNames = async () => {
    throw new Error("tmux weg");
  };
  const kaputt = await Promise.all(Array.from({ length: 4 }, () => openTerminal(id, cookie)));
  await until(() => kaputt.every((t) => t.closed() !== undefined));
  expect(ptys).toHaveLength(0);
  tmux.listNames = echt;
  // Beide Plätze sind wieder frei.
  const a = await openTerminal(id, cookie);
  const b = await openTerminal(id, cookie);
  await until(() => ptys.length === 2);
  expect([a.closed(), b.closed()]).toEqual([undefined, undefined]);
  a.ws.terminate();
  b.ws.terminate();
  await until(() => ptys.every((p) => p.killed));
  const c = await openTerminal(id, cookie);
  await until(() => ptys.length === 3);
  expect(c.closed()).toBeUndefined();
});

test("Terminal und Shell schließen, sobald die Sitzung beendet wird (Abmelden)", async () => {
  setSessionCheckMs(30);
  try {
    const cookie = await loginCookie();
    const id = await runningSession(cookie);
    const term = await openTerminal(id, cookie);
    await api("POST", "/api/auth/logout", cookie);
    await until(() => term.closed() !== undefined);
    expect(term.closed()?.code).toBe(4401);
  } finally {
    setSessionCheckMs(5_000);
  }
});

test("Terminal: unbekannte Session schließt mit 4404", async () => {
  const cookie = await loginCookie();
  const t = await openTerminal(999, cookie);
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(4404);
});

test("Terminal: nicht laufende Session schließt mit 4409", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  await api("POST", `/api/sessions/${id}/stop`, cookie);
  const t = await openTerminal(id, cookie);
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(4409);
  expect(ptys).toHaveLength(0);
});

test("Terminal hängt per tmux attach an die Session und leitet Ein- und Ausgabe weiter", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie, "mein-proj");
  const t = await openTerminal(id, cookie, "?cols=100&rows=30");
  await until(() => ptys.length === 1);

  expect(ptys[0]!.file).toBe("tmux");
  expect(ptys[0]!.args).toEqual(["-u", "attach-session", "-t", "=mein-proj", ";", "set-option", "mouse", "on"]);
  expect(ptys[0]!.size).toEqual({ cols: 100, rows: 30 });

  ptys[0]!.emit("hallo\r\n");
  await until(() => t.messages.length === 1);
  expect(t.messages[0]).toBe("hallo\r\n");

  t.ws.send(JSON.stringify({ type: "input", data: "ls\r" }));
  t.ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
  await until(() => ptys[0]!.written.length === 1 && ptys[0]!.sizes.length === 1);
  expect(ptys[0]!.written).toEqual(["ls\r"]);
  expect(ptys[0]!.sizes).toEqual([{ cols: 120, rows: 40 }]);
  t.ws.terminate();
});

test("Terminal: Nachrichten direkt nach dem Verbinden gehen nicht verloren", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const t = await openTerminal(id, cookie);
  // Sofort senden, noch bevor der Server das Terminal gestartet hat.
  t.ws.send(JSON.stringify({ type: "resize", cols: 90, rows: 33 }));
  t.ws.send(JSON.stringify({ type: "input", data: "x" }));
  await until(() => ptys[0]?.written.length === 1);
  expect(ptys[0]!.sizes).toEqual([{ cols: 90, rows: 33 }]);
  t.ws.terminate();
});

test("Terminal: Größen werden begrenzt", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const t = await openTerminal(id, cookie, "?cols=9999&rows=1");
  await until(() => ptys.length === 1);
  expect(ptys[0]!.size).toEqual({ cols: 500, rows: 3 });
  t.ws.send(JSON.stringify({ type: "resize", cols: 1, rows: 100000 }));
  await until(() => ptys[0]!.sizes.length === 1);
  expect(ptys[0]!.sizes[0]).toEqual({ cols: 10, rows: 200 });
  t.ws.terminate();
});

test("Terminal: Trennen beendet nur den Client, nicht die tmux-Session", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie, "bleibt");
  const t = await openTerminal(id, cookie);
  await until(() => ptys.length === 1);
  t.ws.terminate();
  await until(() => ptys[0]!.killed);
  expect(tmux.killed).toEqual([]);
  expect(tmux.names.has("bleibt")).toBe(true);
});

test("Terminal: Prozessende schließt die Verbindung", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const t = await openTerminal(id, cookie);
  await until(() => ptys.length === 1);
  ptys[0]!.exit();
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(1000);
});

test("Terminal: ungültige oder zu große Nachrichten schließen mit 4400", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  for (const bad of [
    "kein json",
    JSON.stringify({ type: "unbekannt" }),
    JSON.stringify({ type: "input", data: 5 }),
    JSON.stringify({ type: "input", data: "x".repeat(70 * 1024) }),
    JSON.stringify({ type: "resize", cols: "a", rows: 1 }),
    "null",
  ]) {
    const t = await openTerminal(id, cookie);
    await until(() => ptys.length > 0);
    t.ws.send(bad);
    await until(() => t.closed() !== undefined);
    expect(t.closed()!.code, bad.slice(0, 30)).toBe(4400);
    ptys.length = 0;
  }
});

test("Terminal: Begrenzung gleichzeitiger Verbindungen", async () => {
  const cookie = await loginCookie();
  const id = await runningSession(cookie);
  const a = await openTerminal(id, cookie);
  const b = await openTerminal(id, cookie);
  await until(() => ptys.length === 2);
  const c = await openTerminal(id, cookie);
  await until(() => c.closed() !== undefined);
  expect(c.closed()!.code).toBe(4429);
  a.ws.terminate();
  b.ws.terminate();
});

// --- Export und Import ---

const BACKUP = (sessions: object[]) => ({ format: "tmux-manager-config", version: 1, sessions });

test("Export und Import verlangen Anmeldung", async () => {
  expect((await app.inject({ method: "GET", url: "/api/config/export", headers: HEADERS })).statusCode).toBe(401);
  expect(
    (await app.inject({ method: "POST", url: "/api/config/import", headers: HEADERS, payload: BACKUP([]) })).statusCode,
  ).toBe(401);
});

test("Export enthält nur die Session-Einstellungen und kommt als Download", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "b-zwei", folder: "ordner", autostart: false });
  await api("POST", "/api/sessions", cookie, { name: "a-eins", resume: false });
  const res = await api("GET", "/api/config/export", cookie);
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="tmux-manager-config-\d{4}-\d{2}-\d{2}\.json"$/);
  expect(res.headers["cache-control"]).toBe("no-store");
  const body = res.json();
  expect(body).toMatchObject({ format: "tmux-manager-config", version: 1 });
  expect(body.sessions).toEqual([
    { name: "a-eins", folder: "a-eins", autostart: true, resume: false },
    { name: "b-zwei", folder: "ordner", autostart: false, resume: true },
  ]);
  // Keine Zugangsdaten und keine internen Zustände in der Datei.
  const text = res.body;
  expect(text).not.toMatch(/password|passkey|token|started_before|hash/i);
});

test("Import legt Sessions an, startet aber nichts", async () => {
  const cookie = await loginCookie();
  const res = await api("POST", "/api/config/import", cookie, BACKUP([
    { name: "alt-a", folder: "ordner-a", autostart: false, resume: true },
    { name: "alt-b" },
  ]));
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ created: 2, skipped: [] });
  expect(tmux.starts).toEqual([]);
  const list = (await api("GET", "/api/sessions", cookie)).json();
  expect(list).toEqual([
    { id: expect.any(Number), hostId: "pi", name: "alt-a", displayName: null, folder: "ordner-a", autostart: false, resume: true, status: "beendet" },
    { id: expect.any(Number), hostId: "pi", name: "alt-b", displayName: null, folder: "alt-b", autostart: true, resume: true, status: "beendet" },
  ]);
  // Der Ordner wird erst beim Start angelegt.
  expect(existsSync(path.join(projectsDir, "ordner-a"))).toBe(false);
});

test("Import überschreibt nichts und fasst fremde tmux-Sessions nicht an", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "vorhanden", folder: "original" });
  tmux.names.add("fremdprojekt");
  tmux.starts.length = 0;

  const res = await api("POST", "/api/config/import", cookie, BACKUP([
    { name: "vorhanden", folder: "anders", autostart: false },
    { name: "VORHANDEN" },
    { name: "fremdprojekt" },
    { name: "neu" },
    { name: "neu" },
  ]));
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({
    created: 1,
    skipped: [
      { name: "vorhanden", reason: expect.stringContaining("already exists"), code: "backup.skipExists" },
      { name: "VORHANDEN", reason: expect.stringContaining("already exists"), code: "backup.skipExists" },
      { name: "fremdprojekt", reason: expect.stringContaining("tmux"), code: "backup.skipInTmux" },
      { name: "neu", reason: expect.stringContaining("already exists"), code: "backup.skipExists" },
    ],
  });
  const list = (await api("GET", "/api/sessions", cookie)).json();
  expect(list.map((s: { name: string }) => s.name)).toEqual(["neu", "vorhanden"]);
  expect(list.find((s: { name: string }) => s.name === "vorhanden")).toMatchObject({ folder: "original", autostart: true });
  expect(tmux.starts).toEqual([]);
  expect(tmux.killed).toEqual([]);
});

test("Import lehnt ungültige Dateien ab und legt dann nichts an", async () => {
  const cookie = await loginCookie();
  for (const payload of [
    {},
    { format: "anderes", version: 1, sessions: [] },
    { format: "tmux-manager-config", version: 2, sessions: [] },
    BACKUP([{ name: "../etc" }]),
    BACKUP([{ name: "gut" }, { name: "a b" }]),
    BACKUP([{ name: "ok", folder: "../../root" }]),
    BACKUP([{ name: "ok", folder: "/etc" }]),
    BACKUP([{ name: "ok", autostart: "ja" }]),
    BACKUP([{}]),
    BACKUP(Array.from({ length: 201 }, (_, i) => ({ name: `s${i}` }))),
  ]) {
    const res = await api("POST", "/api/config/import", cookie, payload);
    expect(res.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
  }
  expect((await api("GET", "/api/sessions", cookie)).json()).toEqual([]);
});

test("Import prüft den Origin", async () => {
  const cookie = await loginCookie();
  const res = await app.inject({
    method: "POST",
    url: "/api/config/import",
    headers: { host: "tmux.test", origin: "https://evil.example", cookie },
    payload: BACKUP([{ name: "x" }]),
  });
  expect(res.statusCode).toBe(403);
});

test("Export und Import ergeben wieder dieselben Sessions", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "rund", folder: "um", autostart: false, resume: false });
  const exported = (await api("GET", "/api/config/export", cookie)).json();
  await api("DELETE", `/api/sessions/${(await api("GET", "/api/sessions", cookie)).json()[0].id}`, cookie);
  const res = await api("POST", "/api/config/import", cookie, exported);
  expect(res.json()).toEqual({ created: 1, skipped: [] });
  expect((await api("GET", "/api/sessions", cookie)).json()).toEqual([
    { id: expect.any(Number), hostId: "pi", name: "rund", displayName: null, folder: "um", autostart: false, resume: false, status: "beendet" },
  ]);
});

// --- Zwischenspeicher der Sessionliste ---

class CountingTmux extends FakeTmux {
  listCalls = 0;
  delayMs = 0;
  async listNames() {
    this.listCalls++;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return super.listNames();
  }
}

// Ersetzt die App aus beforeEach durch eine mit zählender tmux-Attrappe und eigener Speicherdauer.
async function appWithListCache(listCacheMs: number): Promise<CountingTmux> {
  await app.close();
  const counting = new CountingTmux();
  tmux = counting;
  const db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  app = await buildApp({
    db,
    sessions: { tmux: counting, projectsDir, claudeBin: "/opt/claude", claudeConfigFile, listCacheMs },
  });
  await app.ready();
  return counting;
}

test("Liste: wiederholte Abfragen nutzen den Zwischenspeicher", async () => {
  const counting = await appWithListCache(60_000);
  const cookie = await loginCookie();
  await api("GET", "/api/sessions", cookie);
  await api("GET", "/api/sessions", cookie);
  await api("GET", "/api/sessions", cookie);
  expect(counting.listCalls).toBe(1);
});

test("Liste: gleichzeitige Abfragen teilen sich eine tmux-Abfrage", async () => {
  const counting = await appWithListCache(60_000);
  counting.delayMs = 50;
  const cookie = await loginCookie();
  await Promise.all([
    api("GET", "/api/sessions", cookie),
    api("GET", "/api/sessions", cookie),
    api("GET", "/api/sessions", cookie),
  ]);
  expect(counting.listCalls).toBe(1);
});

test("Liste: Anlegen, Stoppen, Starten und Löschen zeigen sofort den neuen Stand", async () => {
  await appWithListCache(60_000);
  const cookie = await loginCookie();
  const status = async () => (await api("GET", "/api/sessions", cookie)).json()[0]?.status;

  expect(await status()).toBeUndefined(); // Speicher mit leerer Liste gefüllt
  const { id } = (await api("POST", "/api/sessions", cookie, { name: "s1" })).json();
  expect(await status()).toBe("läuft");
  await api("POST", `/api/sessions/${id}/stop`, cookie);
  expect(await status()).toBe("beendet");
  await api("POST", `/api/sessions/${id}/start`, cookie);
  expect(await status()).toBe("läuft");
  await api("POST", `/api/sessions/${id}/restart`, cookie);
  expect(await status()).toBe("läuft");
  await api("DELETE", `/api/sessions/${id}`, cookie);
  expect(await status()).toBeUndefined();
});

test("Liste: eine Änderung von außen erscheint erst nach Ablauf der Speicherdauer", async () => {
  const counting = await appWithListCache(80);
  const cookie = await loginCookie();
  await api("POST", "/api/sessions", cookie, { name: "s1" });
  expect((await api("GET", "/api/sessions", cookie)).json()[0].status).toBe("läuft");

  counting.names.delete("s1"); // die Session wurde außerhalb der App beendet
  expect((await api("GET", "/api/sessions", cookie)).json()[0].status).toBe("läuft"); // noch gespeichert
  await new Promise((r) => setTimeout(r, 120));
  expect((await api("GET", "/api/sessions", cookie)).json()[0].status).toBe("beendet");
});

test("Entscheidungen nutzen nie den Zwischenspeicher", async () => {
  const counting = await appWithListCache(60_000);
  const cookie = await loginCookie();
  const { id } = (await api("POST", "/api/sessions", cookie, { name: "s1" })).json();
  await api("GET", "/api/sessions", cookie); // Speicher: s1 läuft

  // s1 wird außerhalb der App beendet, der Speicher weiß davon nichts.
  counting.names.delete("s1");
  // Starten darf nicht an dem veralteten "läuft" scheitern (409), sondern muss wirklich starten.
  const started = await api("POST", `/api/sessions/${id}/start`, cookie);
  expect(started.statusCode).toBe(200);
  expect(counting.starts.filter((s) => s.name === "s1")).toHaveLength(2);

  // Eine fremde Session mit demselben Namen wird erkannt, auch wenn der Speicher sie nicht kennt.
  await api("GET", "/api/sessions", cookie);
  counting.names.add("fremd");
  const dup = await api("POST", "/api/sessions", cookie, { name: "fremd" });
  expect(dup.statusCode).toBe(409);
  expect(counting.killed).toEqual([]);
});

test("Liste: Zwischenspeicher lässt sich abschalten", async () => {
  const counting = await appWithListCache(0);
  const cookie = await loginCookie();
  await api("GET", "/api/sessions", cookie);
  await api("GET", "/api/sessions", cookie);
  expect(counting.listCalls).toBe(2);
});

test("Passwort ändern: nur mit aktuellem Passwort, andere Sitzungen enden, neues Passwort gilt", async () => {
  const cookie = await loginCookie();
  const other = await loginCookie();
  const NEU = "ein-ganz-neues-passwort";

  // Ohne Anmeldung, mit falschem aktuellem Passwort, zu kurz, gleich: abgelehnt.
  const anon = await app.inject({ method: "POST", url: "/api/auth/password", headers: HEADERS, payload: { current: PASSWORD, next: NEU } });
  expect(anon.statusCode).toBe(401);
  expect(anon.json().code).toBe("common.unauthorized");
  const falsch = await api("POST", "/api/auth/password", cookie, { current: "falsch", next: NEU });
  expect(falsch.statusCode).toBe(401);
  expect(falsch.json().code).toBe("auth.currentPasswordWrong");
  // Zu kurz: das Schema von Fastify lehnt ab, die Antwort trägt trotzdem einen Code.
  const kurz = await api("POST", "/api/auth/password", cookie, { current: PASSWORD, next: "kurz" });
  expect(kurz.statusCode).toBe(400);
  expect(kurz.json()).toEqual({ error: "Invalid request.", code: "common.badRequest" });
  const gleich = await api("POST", "/api/auth/password", cookie, { current: PASSWORD, next: PASSWORD });
  expect(gleich.statusCode).toBe(400);
  expect(gleich.json().code).toBe("auth.passwordUnchanged");

  const ok = await api("POST", "/api/auth/password", cookie, { current: PASSWORD, next: NEU });
  expect(ok.statusCode).toBe(200);

  // Aktuelle Sitzung bleibt, andere endet.
  expect((await api("GET", "/api/auth/me", cookie)).statusCode).toBe(200);
  expect((await api("GET", "/api/auth/me", other)).statusCode).toBe(401);
  expect((await login(PASSWORD)).statusCode).toBe(401);
  expect((await login(NEU)).statusCode).toBe(200);
});

test("Passwort ändern: Sperre nach fünf falschen aktuellen Passwörtern", async () => {
  const cookie = await loginCookie();
  for (let i = 0; i < 5; i++) {
    await api("POST", "/api/auth/password", cookie, { current: "falsch", next: "ein-ganz-neues-passwort" });
  }
  const res = await api("POST", "/api/auth/password", cookie, { current: PASSWORD, next: "ein-ganz-neues-passwort" });
  expect(res.statusCode).toBe(429);
  expect(res.json().code).toBe("common.tooManyAttempts");
});

async function openShell(cookie: string, host = "pi", query = "") {
  const messages: string[] = [];
  let closeInfo: { code: number; reason: string } | undefined;
  const ws = await app.injectWS(
    `/api/hosts/${host}/shell${query}`,
    { headers: { ...HEADERS, cookie } },
    {
      onInit(w) {
        w.on("message", (d) => messages.push(d.toString()));
        w.on("close", (code, reason) => (closeInfo = { code, reason: reason.toString() }));
      },
    },
  );
  return { ws, messages, closed: () => closeInfo };
}

test("Shell: ohne Anmeldung oder mit fremdem Origin abgelehnt", async () => {
  const cookie = await loginCookie();
  await expect(app.injectWS("/api/hosts/pi/shell", { headers: HEADERS })).rejects.toThrow();
  await expect(
    app.injectWS("/api/hosts/pi/shell", { headers: { host: "tmux.test", origin: "http://boese.example", cookie } }),
  ).rejects.toThrow();
});

test("Shell: ohne Passwort-Bestätigung schließt mit 4401 (auch bei unbekanntem Host), danach unbekannter Host mit 4404", async () => {
  const cookie = await loginCookie();
  const t = await openShell(cookie);
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(4401);
  const u = await openShell(cookie, "unbekannt");
  await until(() => u.closed() !== undefined);
  expect(u.closed()!.code).toBe(4401);
  expect(ptys).toHaveLength(0);

  await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD });
  const v = await openShell(cookie, "unbekannt");
  await until(() => v.closed() !== undefined);
  expect(v.closed()!.code).toBe(4404);
});

test("Passwort-Bestätigung: falsches Passwort 401, ohne Anmeldung 401, richtiges gilt", async () => {
  const cookie = await loginCookie();
  expect((await app.inject({ method: "POST", url: "/api/auth/reauth", headers: HEADERS, payload: { password: PASSWORD } })).statusCode).toBe(401);
  const bad = await api("POST", "/api/auth/reauth", cookie, { password: "falsch" });
  expect(bad.statusCode).toBe(401);
  expect(bad.json().code).toBe("auth.passwordWrong");
  expect((await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD })).statusCode).toBe(200);
});

test("Shell: nach Bestätigung startet die Login-Shell im Home-Ordner und leitet Ein- und Ausgabe weiter", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD });
  const t = await openShell(cookie, "pi", "?cols=100&rows=30");
  await until(() => ptys.length === 1);
  expect(ptys[0]!.file).toBe("/bin/testsh");
  expect(ptys[0]!.args).toEqual(["-l"]);
  expect(ptys[0]!.size).toEqual({ cols: 100, rows: 30 });

  ptys[0]!.emit("pi@host:~$ ");
  await until(() => t.messages.length === 1);
  t.ws.send(JSON.stringify({ type: "input", data: "ls\r" }));
  await until(() => ptys[0]!.written.length === 1);
  expect(ptys[0]!.written).toEqual(["ls\r"]);

  // Beendet die Shell (exit), schließt die Verbindung normal.
  ptys[0]!.exit();
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(1000);
});

test("Shell: Verbindung schließen beendet den Prozess, Obergrenze gilt", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD });
  const a = await openShell(cookie);
  await until(() => ptys.length === 1);
  const b = await openShell(cookie);
  await until(() => b.closed() !== undefined);
  expect(b.closed()!.code).toBe(4429);
  expect(ptys).toHaveLength(1);
  a.ws.terminate();
  await until(() => ptys[0]!.killed);
});

test("Passwort-Bestätigung läuft nach fünf Minuten ab", async () => {
  const cookie = await loginCookie();
  await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD });
  try {
    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1000);
    const t = await openShell(cookie);
    await until(() => t.closed() !== undefined);
    expect(t.closed()!.code).toBe(4401);
  } finally {
    vi.useRealTimers();
  }
});

test("Passwort-Bestätigung: Sperre nach fünf falschen Passwörtern", async () => {
  const cookie = await loginCookie();
  for (let i = 0; i < 5; i++) await api("POST", "/api/auth/reauth", cookie, { password: "falsch" });
  const gesperrt = await api("POST", "/api/auth/reauth", cookie, { password: PASSWORD });
  expect(gesperrt.statusCode).toBe(429);
  expect(gesperrt.json().code).toBe("common.tooManyAttempts");
});

// Sitzungs-Cookie: im Produktivbetrieb „Secure“ (Browser speichern es nur über HTTPS), außer der Betreiber hat
// ausdrücklich INSECURE_HTTP=1 gesetzt (reiner Heimnetzbetrieb ohne HTTPS).
async function loginCookieHeader(): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: HEADERS,
    payload: { username: "alice", password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return String(res.headers["set-cookie"]);
}

test("Cookie ist im Produktivbetrieb Secure", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("INSECURE_HTTP", "");
  try {
    expect(await loginCookieHeader()).toMatch(/;\s*Secure/i);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("INSECURE_HTTP=1 setzt das Cookie ohne Secure (Heimnetz ohne HTTPS), HttpOnly und Strict bleiben", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("INSECURE_HTTP", "1");
  try {
    const cookie = await loginCookieHeader();
    expect(cookie).not.toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Nur der Wert 1 schaltet Secure ab (kein „true“, kein „0“)", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    for (const v of ["0", "true", "yes"]) {
      vi.stubEnv("INSECURE_HTTP", v);
      expect(await loginCookieHeader()).toMatch(/;\s*Secure/i);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

// --- Anzeigename (nur in der App) ---

test("Anzeigename ändern: tmux-Name bleibt, Zurücksetzen mit null oder leer, Ränder werden entfernt", async () => {
  const cookie = await loginCookie();
  const id = (await api("POST", "/api/sessions", cookie, { name: "tm" })).json().id as number;
  const set = await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: "  Mein Projekt  " });
  expect(set.statusCode).toBe(200);
  expect(set.json()).toMatchObject({ id, name: "tm", displayName: "Mein Projekt" });
  expect((await api("GET", "/api/sessions", cookie)).json()[0]).toMatchObject({ name: "tm", displayName: "Mein Projekt", status: "läuft" });
  // Der tmux-Name und der Start bleiben unberührt.
  expect(tmux.names.has("tm")).toBe(true);
  expect(tmux.starts).toHaveLength(1);
  expect((await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: "   " })).json().displayName).toBeNull();
  await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: "Neu" });
  expect((await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: null })).json().displayName).toBeNull();
});

test("Anzeigename: ungültige Eingaben, unbekannte Session, Anmeldung", async () => {
  const cookie = await loginCookie();
  const id = (await api("POST", "/api/sessions", cookie, { name: "tm" })).json().id as number;
  const tooLong = await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: "x".repeat(61) });
  expect(tooLong.statusCode).toBe(400);
  expect(tooLong.json()).toMatchObject({ code: "sessions.displayNameInvalid", params: { max: 60 } });
  expect((await api("PATCH", `/api/sessions/${id}`, cookie, { displayName: "a\u0007b" })).json().code).toBe("sessions.displayNameInvalid");
  expect((await api("PATCH", `/api/sessions/${id}`, cookie, {})).statusCode).toBe(400);
  const gone = await api("PATCH", "/api/sessions/999", cookie, { displayName: "x" });
  expect(gone.statusCode).toBe(404);
  expect(gone.json().code).toBe("sessions.notFound");
  const anon = await app.inject({ method: "PATCH", url: `/api/sessions/${id}`, headers: HEADERS, payload: { displayName: "x" } });
  expect(anon.statusCode).toBe(401);
});

test("Anzeigename steht in der Sicherung (nur wenn gesetzt) und kommt beim Einspielen zurück", async () => {
  const cookie = await loginCookie();
  const a = (await api("POST", "/api/sessions", cookie, { name: "a-eins" })).json().id as number;
  await api("POST", "/api/sessions", cookie, { name: "b-zwei" });
  await api("PATCH", `/api/sessions/${a}`, cookie, { displayName: "Erste" });
  const sessions = (await api("GET", "/api/config/export", cookie)).json().sessions;
  expect(sessions[0]).toEqual({ name: "a-eins", folder: "a-eins", autostart: true, resume: true, displayName: "Erste" });
  expect(sessions[1]).not.toHaveProperty("displayName");
  await api("DELETE", `/api/sessions/${a}`, cookie);
  const imp = await api("POST", "/api/config/import", cookie, BACKUP([sessions[0], { name: "c-drei", displayName: "a\u0007b" }]));
  expect(imp.json()).toEqual({ created: 2, skipped: [] });
  const list = (await api("GET", "/api/sessions", cookie)).json();
  expect(list.find((s: { name: string }) => s.name === "a-eins").displayName).toBe("Erste");
  // Ungültiger Anzeigename wird verworfen, die Session entsteht trotzdem.
  expect(list.find((s: { name: string }) => s.name === "c-drei").displayName).toBeNull();
});

test("GET /api/version verlangt Anmeldung; /api/health bleibt offen und ohne Version", async () => {
  expect((await app.inject({ method: "GET", url: "/api/version", headers: HEADERS })).statusCode).toBe(401);
  const cookie = await loginCookie();
  const res = await api("GET", "/api/version", cookie);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ version: expect.any(String), commit: expect.any(String), builtAt: expect.any(String) });
  expect((await app.inject({ method: "GET", url: "/api/health" })).json()).toEqual({ status: "ok" });
});

async function appWithoutLocalSessions() {
  await app.close();
  const db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  const noTmux = new FakeTmux();
  noTmux.listNames = async () => {
    throw new Error("tmux fehlt");
  };
  app = await buildApp({ db, sessions: { tmux: noTmux, projectsDir, claudeBin: "/opt/claude", claudeConfigFile, localSessions: false } });
  await app.ready();
  return db;
}

test("ohne lokale Sessions: Liste braucht kein tmux, Anlegen und Import werden abgelehnt", async () => {
  const db = await appWithoutLocalSessions();
  const cookie = await loginCookie();
  const list = await api("GET", "/api/sessions", cookie);
  expect(list.statusCode).toBe(200);
  expect(list.json()).toEqual([]);
  const created = await api("POST", "/api/sessions", cookie, { name: "a" });
  expect(created.statusCode).toBe(409);
  expect(created.json().code).toBe("sessions.localDisabled");
  const imported = await api("POST", "/api/config/import", cookie, { format: "tmux-manager-config", version: 1, sessions: [{ name: "a" }] });
  expect(imported.statusCode).toBe(409);
  expect(imported.json().code).toBe("sessions.localDisabled");
  const hosts = await api("GET", "/api/hosts", cookie);
  expect(hosts.json()[0]).toMatchObject({ id: "pi", localSessions: false });
  await autostartAll(db, app.localConfig, app.log);
});
