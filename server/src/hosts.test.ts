import { beforeEach, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { migrate, openDb } from "./db.js";
import { autostartAll } from "./tmuxSessions.js";
import { shq } from "./sessionTargets.js";
import { upsertUser } from "./users.js";
import { classifyFailure, parseRemoteOutput, remoteScript } from "./hosts.js";
import { cleanHardware } from "./host.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expandHome, fingerprintOf, isValidAddress, isValidHostPath, parseKeyscan, realSshDeps, sshArgs } from "./ssh.js";
import { FAKE_FINGERPRINT, FAKE_KEY_BLOB, FakePty, FakeSsh, FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
const HOST = { name: "Docker", address: "192.0.2.9", port: 22, username: "pi", fingerprint: FAKE_FINGERPRINT };

let db: ReturnType<typeof openDb>;
let fakeTmux: FakeTmux;
let app: FastifyInstance;
let ssh: FakeSsh;
let ptys: FakePty[];

beforeEach(async () => {
  db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  ssh = new FakeSsh();
  ptys = [];
  app = await buildApp({
    db,
    ssh,
    sessions: { tmux: (fakeTmux = new FakeTmux()), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig(), listCacheMs: 0 },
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

async function cookie(): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  const c = `sid=${res.cookies[0]!.value}`;
  // Hosts anlegen und ändern verlangt eine frische Bestätigung.
  await app.inject({ method: "POST", url: "/api/auth/reauth", headers: { ...HEADERS, cookie: c }, payload: { password: PASSWORD } });
  return c;
}
async function api(method: "GET" | "POST" | "DELETE" | "PATCH", url: string, c: string, payload?: object) {
  return app.inject({ method, url, headers: { ...HEADERS, cookie: c }, ...(payload ? { payload } : {}) });
}
async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("Bedingung nicht rechtzeitig erfüllt");
    await new Promise((r) => setTimeout(r, 10));
  }
}

// --- ssh.ts: reine Funktionen ---

test("Fingerabdruck wird wie bei ssh-keygen -l berechnet", () => {
  expect(fingerprintOf(FAKE_KEY_BLOB)).toBe(FAKE_FINGERPRINT);
});

test("ssh-keyscan-Ausgabe: Kommentare und Unbekanntes werden übersprungen", () => {
  const keys = parseKeyscan(`# 192.0.2.9:22 SSH-2.0-OpenSSH\n192.0.2.9 ssh-ed25519 ${FAKE_KEY_BLOB}\nmüll\n192.0.2.9 ssh-foo AAAA\n`);
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatchObject({ type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT });
});

test("Adressen: Optionen und Sonderzeichen werden abgelehnt", () => {
  for (const bad of ["-oProxyCommand=x", "a@b", "host name", "a;b", "", "-h", "a..b", "x".repeat(300), "::1"]) {
    expect(isValidAddress(bad)).toBe(false);
  }
  for (const good of ["192.0.2.9", "docker.example.com", "host-1"]) expect(isValidAddress(good)).toBe(true);
});

test("sshArgs: feste Sicherheitsoptionen, Ziel nach --, ungültige Angaben werfen", () => {
  const target = { address: "192.0.2.9", port: 22, username: "pi" };
  const args = sshArgs({ target, keyFile: "/k", knownHostsFile: "/kh", tty: true });
  for (const need of ["StrictHostKeyChecking=yes", "BatchMode=yes", "IdentitiesOnly=yes", "IdentityAgent=none", "ForwardAgent=no", "ForwardX11=no", "UserKnownHostsFile=/kh", "GlobalKnownHostsFile=/dev/null", "PreferredAuthentications=publickey"]) {
    expect(args).toContain(need);
  }
  expect(args.slice(0, 2)).toEqual(["-F", "/dev/null"]);
  expect(args).toContain("-tt");
  expect(args.slice(-2)).toEqual(["--", "192.0.2.9"]);
  expect(sshArgs({ target, keyFile: "/k", knownHostsFile: "/kh", command: ["sh", "-s"] })).not.toContain("-tt");
  expect(() => sshArgs({ target: { ...target, address: "-oProxyCommand=x" }, keyFile: "/k", knownHostsFile: "/kh" })).toThrow();
  expect(() => sshArgs({ target: { ...target, port: 0 }, keyFile: "/k", knownHostsFile: "/kh" })).toThrow();
  expect(() => sshArgs({ target: { ...target, username: "a b" }, keyFile: "/k", knownHostsFile: "/kh" })).toThrow();
});

// --- Prüfung des Fremdhosts ---

test("Fehlerarten von ssh werden unterschieden", () => {
  const r = (stderr: string, code: number | null = 255) => classifyFailure({ stdout: "", stderr, code });
  expect(r("Host key verification failed.").connection).toBe("hostkey");
  expect(r("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@").connection).toBe("hostkey");
  expect(r("pi@192.0.2.9: Permission denied (publickey).").connection).toBe("auth");
  expect(r("ssh: connect to host 192.0.2.9 port 22: Connection refused").connection).toBe("unreachable");
  expect(r("", null)).toMatchObject({ connection: "unreachable", hintCode: "connectTimeout", hint: "Timeout while connecting." });
  expect(r("ssh: connect to host 192.0.2.9 port 22: Connection refused")).toMatchObject({ hintCode: "unreachable" });
  expect(r("Host key verification failed.")).toMatchObject({ hintCode: "hostkey" });
  expect(r("pi@192.0.2.9: Permission denied (publickey).")).toMatchObject({ hintCode: "authMissing" });
});

test("Prüfskript-Ausgabe: nur loggedIn und Ablauf werden übernommen, E-Mail wird verworfen", () => {
  const out = [
    "USER=pi", "HOME=/home/pi", "TMUX_PATH=/usr/bin/tmux", "TMUX_V=tmux 3.8", "CLAUDE=1", "CLAUDE_V=2.1.353 (Claude Code)",
    "AUTH_BEGIN", JSON.stringify({ loggedIn: true, email: "geheim@example.com", orgName: "Org", loginExpiresAt: "2099-01-01T00:00:00Z" }), "AUTH_END", "PROJ_EXISTS=1",
  ].join("\n");
  const info = parseRemoteOutput(out);
  expect(info.tmux).toEqual({ installed: true, version: "tmux 3.8", path: "/usr/bin/tmux" });
  expect(info.claude).toMatchObject({ installed: true, version: "2.1.353 (Claude Code)", path: "/home/pi/.local/bin/claude" });
  expect(info.login.state).toBe("angemeldet");
  expect(JSON.stringify(info)).not.toContain("geheim");
  expect(info.user).toEqual({ name: "pi", home: "/home/pi", projectsDir: "/home/pi/tmux_projects", projectsDirExists: true });
});

test("Host ohne tmux und ohne Claude", () => {
  const info = parseRemoteOutput("USER=pi\nHOME=/home/pi\n");
  expect(info.tmux.installed).toBe(false);
  expect(info.claude.installed).toBe(false);
  expect(info.login.state).toBe("nicht installiert");
  expect(info.user.projectsDirExists).toBe(false);
});

test("Prüfskript-Ausgabe ohne Docker", () => {
  expect(parseRemoteOutput("USER=pi\nHOME=/home/pi\n").docker).toEqual({ installed: false, usable: false });
});

test("Prüfskript-Ausgabe: Docker nutzbar", () => {
  const info = parseRemoteOutput("USER=pi\nHOME=/home/pi\nDOCKER_PATH=/usr/bin/docker\nDOCKER_V=Docker version 27.0.1, build abc\nDOCKER_RC=0\nDOCKER_ERR=27.0.1\n");
  expect(info.docker).toEqual({ installed: true, version: "Docker version 27.0.1, build abc", path: "/usr/bin/docker", usable: true });
});

test("Prüfskript-Ausgabe: Docker nicht nutzbar, nur der Code gelangt nach außen", () => {
  const base = "USER=pi\nHOME=/home/pi\nDOCKER_PATH=/usr/bin/docker\n";
  expect(parseRemoteOutput(base + "DOCKER_RC=1\nDOCKER_ERR=permission denied while trying to connect\n").docker).toMatchObject({ usable: false, hintCode: "dockerPermission" });
  expect(parseRemoteOutput(base + "DOCKER_RC=124\nDOCKER_ERR=\n").docker).toMatchObject({ usable: false, hintCode: "dockerDaemon" });
  const other = parseRemoteOutput(base + "DOCKER_RC=1\nDOCKER_ERR=zufällig geheim\n");
  expect(other.docker).toMatchObject({ usable: false, hintCode: "dockerOther" });
  expect(JSON.stringify(other)).not.toContain("geheim");
});

test("Prüfskript ruft docker nur mit Zeitlimit und ohne stdin auf", () => {
  const script = remoteScript();
  expect(script).toContain("command -v docker");
  expect(script).toContain("info --format '{{.ServerVersion}}'");
  for (const line of script.split("\n").filter((l) => /"\$D" (--version|info)/.test(l))) expect(line).toContain("</dev/null");
});

// --- API ---

test("Hosts: ohne Anmeldung nicht erreichbar, Liste enthält den lokalen Pi", async () => {
  expect((await app.inject({ method: "GET", url: "/api/hosts", headers: HEADERS })).statusCode).toBe(401);
  const c = await cookie();
  const list = (await api("GET", "/api/hosts", c)).json();
  expect(list).toEqual([{ id: "pi", name: "Raspberry Pi", kind: "local", projectsDir: expect.any(String), claudePath: "/opt/claude", localSessions: true }]);
  expect((await api("GET", "/api/hosts/ssh-key", c)).json().publicKey).toMatch(/^ssh-ed25519 /);
});

test("Host anlegen: Fingerabdruck holen, bestätigen, speichern; known_hosts kommt vom Server", async () => {
  const c = await cookie();
  const scan = await api("POST", "/api/hosts/scan", c, { address: "192.0.2.9", port: 22 });
  expect(scan.json().keys).toEqual([{ type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT }]);

  const created = await api("POST", "/api/hosts", c, HOST);
  expect(created.statusCode).toBe(201);
  const id = created.json().id;
  expect((await api("GET", "/api/hosts", c)).json()[1]).toMatchObject({ id, name: "Docker", kind: "ssh", address: "192.0.2.9", port: 22, username: "pi" });

  // Gleicher Name oder gleiche Adresse mit Benutzer: 409.
  expect((await api("POST", "/api/hosts", c, HOST)).statusCode).toBe(409);
});

test("Host anlegen und ändern verlangen eine frische Bestätigung (403 reauth)", async () => {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  const c = `sid=${login.cookies[0]!.value}`;
  const res = await api("POST", "/api/hosts", c, HOST);
  expect(res.statusCode).toBe(403);
  expect(res.json()).toMatchObject({ code: "common.reauth" });
  expect((await api("PATCH", "/api/hosts/pi", c, { name: "x", projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" })).statusCode).toBe(403);
});

test("Host scannen und löschen verlangen eine frische Bestätigung (403 reauth), der Host bleibt erhalten", async () => {
  const c = await cookie(); // mit Bestätigung: Host anlegen
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  // Zweite Anmeldung ohne Bestätigung.
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  const ohne = `sid=${login.cookies[0]!.value}`;

  const scan = await api("POST", "/api/hosts/scan", ohne, { address: "192.0.2.9", port: 22 });
  expect(scan.statusCode).toBe(403);
  expect(scan.json()).toMatchObject({ code: "common.reauth" });
  const del = await api("DELETE", `/api/hosts/${id}`, ohne);
  expect(del.statusCode).toBe(403);
  expect(del.json()).toMatchObject({ code: "common.reauth" });
  expect((await api("GET", "/api/hosts", ohne)).json().map((h: { id: string }) => h.id)).toContain(id);

  // Nach der Bestätigung gehen beide.
  await app.inject({ method: "POST", url: "/api/auth/reauth", headers: { ...HEADERS, cookie: ohne }, payload: { password: PASSWORD } });
  expect((await api("POST", "/api/hosts/scan", ohne, { address: "192.0.2.9", port: 22 })).statusCode).toBe(200);
  expect((await api("DELETE", `/api/hosts/${id}`, ohne)).statusCode).toBe(200);
});

test("Host anlegen: gespeichert wird nur der bestätigte Schlüssel, nicht alles, was der Host anbietet", async () => {
  const c = await cookie();
  ssh.keys = [
    { type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT, line: `192.0.2.9 ssh-ed25519 ${FAKE_KEY_BLOB}` },
    { type: "ssh-rsa", fingerprint: "SHA256:anderer", line: "192.0.2.9 ssh-rsa BBBB" },
  ];
  expect((await api("POST", "/api/hosts", c, HOST)).statusCode).toBe(201);
  const row = db.prepare("SELECT known_hosts FROM hosts").get() as { known_hosts: string };
  expect(row.known_hosts).toContain(FAKE_KEY_BLOB);
  expect(row.known_hosts).not.toContain("ssh-rsa");
});

test("Host anlegen: falscher Fingerabdruck, ungültige Angaben und der Name des lokalen Hosts werden abgelehnt", async () => {
  const c = await cookie();
  expect((await api("POST", "/api/hosts", c, { ...HOST, fingerprint: "SHA256:falsch" })).statusCode).toBe(409);
  for (const bad of [{ address: "-oProxyCommand=x" }, { address: "a@b" }, { port: 0 }, { port: 70000 }, { username: "a b" }, { name: "" }, { name: "Raspberry Pi" }]) {
    const r = await api("POST", "/api/hosts", c, { ...HOST, ...bad });
    expect([400, 409]).toContain(r.statusCode);
  }
  expect((await api("POST", "/api/hosts/scan", c, { address: "-oProxyCommand=x", port: 22 })).statusCode).toBe(400);
  expect(ssh.known.size).toBe(0);
  expect((await api("GET", "/api/hosts", c)).json()).toHaveLength(1);
});

test("Host entfernen", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  expect((await api("DELETE", `/api/hosts/${id}`, c)).statusCode).toBe(200);
  expect((await api("DELETE", `/api/hosts/${id}`, c)).statusCode).toBe(404);
  expect((await api("GET", "/api/hosts", c)).json()).toHaveLength(1);
});

test("Host-Info: Prüfung läuft per ssh mit sh -s, Skript über stdin", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  ssh.result = { stdout: "USER=pi\nHOME=/home/pi\nTMUX_PATH=/usr/bin/tmux\nTMUX_V=tmux 3.8\n", stderr: "", code: 0 };
  const info = (await api("GET", `/api/hosts/${id}/info`, c)).json();
  expect(info).toMatchObject({ connection: "ok", tmux: { installed: true }, claude: { installed: false } });
  expect(ssh.runs).toHaveLength(1);
  expect(ssh.runs[0]!.args.slice(-4)).toEqual(["--", "192.0.2.9", "sh", "-s"]);
  expect(ssh.runs[0]!.input).toContain("command -v tmux");
  expect(ssh.known.get(Number(id))).toContain("ssh-ed25519");
});

test("Host-Info: Schlüssel fehlt auf dem Host → auth, unbekannter Host → 404, lokal → ok", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  ssh.result = { stdout: "", stderr: "pi@192.0.2.9: Permission denied (publickey).", code: 255 };
  expect((await api("GET", `/api/hosts/${id}/info`, c)).json().connection).toBe("auth");
  expect((await api("GET", "/api/hosts/99/info", c)).statusCode).toBe(404);
  expect((await api("GET", "/api/hosts/pi/info", c)).json()).toMatchObject({ connection: "ok", tmux: expect.any(Object) });
});

test("Host-Info: Schreibweisen der Nummer (1, 01, 001) teilen sich eine Prüfung", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  ssh.result = { stdout: "USER=pi\nHOME=/home/pi\n", stderr: "", code: 0 };
  ssh.runs.length = 0;
  for (const n of [`${id}`, `0${id}`, `00${id}`, `000${id}`]) expect((await api("GET", `/api/hosts/${n}/info`, c)).json().connection).toBe("ok");
  expect(ssh.runs).toHaveLength(1);
});

test("Host-Info: nach Entfernen über eine andere Schreibweise und neuem Host mit gleicher Nummer gilt keine alte Prüfung", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  ssh.result = { stdout: "USER=pi\nHOME=/home/pi\n", stderr: "", code: 0 };
  expect((await api("GET", `/api/hosts/${id}/info`, c)).json().connection).toBe("ok");
  expect((await api("DELETE", `/api/hosts/0${id}`, c)).statusCode).toBe(200);
  const again = (await api("POST", "/api/hosts", c, HOST)).json().id;
  expect(again).toBe(id); // SQLite vergibt die Nummer erneut
  ssh.result = { stdout: "", stderr: "pi@192.0.2.9: Permission denied (publickey).", code: 255 };
  expect((await api("GET", `/api/hosts/${id}/info`, c)).json().connection).toBe("auth");
});

test("Host-Info: der lokale Host bleibt unter pi zwischengespeichert", async () => {
  const c = await cookie();
  const a = await api("GET", "/api/hosts/pi/info", c);
  const b = await api("GET", "/api/hosts/pi/info", c);
  expect(a.json().connection).toBe("ok");
  expect(b.json()).toEqual(a.json());
});

// --- Shell auf dem Fremdhost ---

async function openShell(c: string, host: string) {
  let closeInfo: { code: number } | undefined;
  const ws = await app.injectWS(`/api/hosts/${host}/shell`, { headers: { ...HEADERS, cookie: c } }, { onInit: (w) => w.on("close", (code) => (closeInfo = { code })) });
  return { ws, closed: () => closeInfo };
}

test("Fremdhost-Shell: ohne Bestätigung 4401, unbekannt 4404, danach startet ssh -tt", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;

  const fresh = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  const a = await openShell(`sid=${fresh.cookies[0]!.value}`, id);
  await until(() => a.closed() !== undefined);
  expect(a.closed()!.code).toBe(4401);
  // Ohne Bestätigung wird nichts vorbereitet: keine known_hosts-Datei, kein Schlüssel.
  expect(ssh.known.size).toBe(0);
  expect(ptys).toHaveLength(0);

  await api("POST", "/api/auth/reauth", c, { password: PASSWORD });
  const b = await openShell(c, "99");
  await until(() => b.closed() !== undefined);
  expect(b.closed()!.code).toBe(4404);
  const t = await openShell(c, id);
  await until(() => ptys.length === 1);
  expect(ptys[0]!.file).toBe("ssh");
  expect(ptys[0]!.args).toContain("-tt");
  expect(ptys[0]!.args).toContain("StrictHostKeyChecking=yes");
  expect(ptys[0]!.args.slice(-2)).toEqual(["--", "192.0.2.9"]);
  t.ws.terminate();
  await until(() => ptys[0]!.killed);
});

test("Fremdhost-Shell: scheitert die Vorbereitung (SSH-Schlüssel), schließt der Server endgültig mit 4410", async () => {
  const c = await cookie();
  const id = (await api("POST", "/api/hosts", c, HOST)).json().id;
  await api("POST", "/api/auth/reauth", c, { password: PASSWORD });
  ssh.ensureKey = async () => {
    throw new Error("ssh-keygen fehlt");
  };
  const t = await openShell(c, id);
  await until(() => t.closed() !== undefined);
  expect(t.closed()!.code).toBe(4410);
  expect(ptys).toHaveLength(0);
});

test("known_hosts wird atomar geschrieben und beim Entfernen gelöscht", () => {
  const dir = tempProjectsDir();
  const real = realSshDeps(dir);
  const file = real.writeKnownHosts(7, "192.0.2.9 ssh-ed25519 AAAA");
  expect(readFileSync(file, "utf8")).toBe("192.0.2.9 ssh-ed25519 AAAA\n");
  real.writeKnownHosts(7, "192.0.2.9 ssh-ed25519 BBBB");
  expect(readFileSync(file, "utf8")).toContain("BBBB");
  expect(readdirSync(path.dirname(file))).toEqual(["7"]); // keine Temp-Reste
  real.removeKnownHosts(7);
  expect(readdirSync(path.dirname(file))).toEqual([]);
});

// --- tmux-Sessions auf Fremdhosts ---

const OK_OUT = "USER=pi\nHOME=/home/pi\nTMUX_PATH=/usr/bin/tmux\nTMUX_V=tmux 3.8\nCLAUDE=1\nCLAUDE_V=2.1.353\nAUTH_BEGIN\n{\"loggedIn\":true}\nAUTH_END\n";

// Bildet tmux auf dem Fremdhost nach: merkt sich Sessions und antwortet auf die Befehle der App.
function remoteHost(checkOut = OK_OUT) {
  const state = {
    names: new Set<string>(),
    commands: [] as string[],
    down: false,
    // Antwort bei down = true (Standard: Verbindung abgelehnt).
    downResult: { stdout: "", stderr: "ssh: connect to host 192.0.2.9 port 22: Connection refused", code: 255 as number | null },
    checkOut,
    dirs: new Set<string>(),
  };
  ssh.handler = (command) => {
    state.commands.push(command);
    const ok = (stdout = ""): { stdout: string; stderr: string; code: number } => ({ stdout, stderr: "", code: 0 });
    if (state.down) return state.downResult;
    if (command === "sh -s") return ok(state.checkOut);
    if (command.startsWith("printf")) return ok("/home/pi");
    if (command.startsWith("mkdir")) return ok();
    if (command.startsWith("test -d")) {
      const dir = /'([^']+)'/.exec(command)![1]!;
      return state.dirs.has(dir) ? ok() : { stdout: "", stderr: "", code: 1 };
    }
    if (command.startsWith("tmux list-sessions")) {
      return state.names.size ? ok([...state.names].join("\n") + "\n") : { stdout: "", stderr: "no server running", code: 1 };
    }
    const name = /-[st] '=?([^']+)'/.exec(command)?.[1];
    if (command.startsWith("tmux new-session")) {
      if (state.names.has(name!)) return { stdout: "", stderr: "duplicate session: " + name, code: 1 };
      state.names.add(name!);
      return ok();
    }
    if (command.startsWith("tmux kill-session")) {
      state.names.delete(name!);
      return ok();
    }
    return { stdout: "", stderr: "unbekannt", code: 127 };
  };
  return state;
}

// Zweite App auf derselben Datenbank, aber mit kurzer Wartezeit für Fremdhosts (Test „langsamer Host“).
async function buildSlowApp() {
  const slow = await buildApp({
    db,
    ssh,
    sessions: { tmux: fakeTmux, projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig(), listCacheMs: 0, remoteListWaitMs: 150 },
  });
  await slow.ready();
  return slow;
}

async function addHost(c: string): Promise<string> {
  return (await api("POST", "/api/hosts", c, HOST)).json().id;
}

test("Session auf Fremdhost: gesperrt, solange tmux oder Claude fehlt", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost("USER=pi\nHOME=/home/pi\n");
  const noTmux = await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  expect(noTmux.statusCode).toBe(409);
  expect(noTmux.json().code).toBe("hosts.needTmux");

  r.checkOut = "USER=pi\nHOME=/home/pi\nTMUX_PATH=/usr/bin/tmux\nTMUX_V=tmux 3.8\n";
  await new Promise((res) => setTimeout(res, 5100)); // Zwischenspeicher der Prüfung
  const noClaude = await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  expect(noClaude.statusCode).toBe(409);
  expect(noClaude.json().code).toBe("hosts.needClaude");
  expect(noClaude.json().params).toEqual({ path: "/home/pi/.local/bin/claude" });
  expect(r.commands.some((x) => x.startsWith("tmux new-session"))).toBe(false);
}, 15_000);

test("Session auf Fremdhost: anlegen, Befehle, Name je Host eindeutig, Liste, stoppen, löschen", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();

  const created = await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  expect(created.statusCode).toBe(201);
  expect(created.json()).toMatchObject({ hostId: id, name: "proj", status: "läuft" });
  expect(r.commands).toContain("mkdir -p -- '/home/pi/tmux_projects/proj'");
  expect(r.commands).toContain(
    "tmux new-session -d -s 'proj' -c '/home/pi/tmux_projects/proj' '/home/pi/.local/bin/claude' '--remote-control' 'proj'",
  );

  // Derselbe Name auf dem Pi ist erlaubt, auf demselben Host nicht.
  expect((await api("POST", "/api/sessions", c, { name: "proj" })).statusCode).toBe(201);
  expect((await api("POST", "/api/sessions", c, { name: "proj", hostId: id })).statusCode).toBe(409);
  expect((await api("POST", "/api/sessions", c, { name: "proj", hostId: "99" })).statusCode).toBe(404);

  const list = (await api("GET", "/api/sessions", c)).json() as { id: number; hostId: string; status: string }[];
  expect(list.map((s) => [s.hostId, s.status]).sort()).toEqual([[id, "läuft"], ["pi", "läuft"]]);

  const remoteId = list.find((s) => s.hostId === id)!.id;
  expect((await api("POST", `/api/sessions/${remoteId}/stop`, c)).statusCode).toBe(200);
  expect(r.commands).toContain("tmux kill-session -t '=proj'");
  expect(r.names.size).toBe(0);
  expect((await api("POST", `/api/sessions/${remoteId}/start`, c)).statusCode).toBe(200);
  expect(r.names.has("proj")).toBe(true);
  expect((await api("DELETE", `/api/sessions/${remoteId}`, c)).statusCode).toBe(204);
  expect(r.names.size).toBe(0);
});

test("Session auf Fremdhost: Host nicht erreichbar → Status unbekannt in der Liste, 502 bei Aktionen", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  const sid = ((await api("GET", "/api/sessions", c)).json() as { id: number; hostId: string }[]).find((s) => s.hostId === id)!.id;

  r.down = true;
  const list = (await api("GET", "/api/sessions", c)).json() as { hostId: string; status: string }[];
  expect(list.find((s) => s.hostId === id)!.status).toBe("unbekannt");
  const down = await api("POST", `/api/sessions/${sid}/restart`, c);
  expect(down.statusCode).toBe(502);
  expect(down.json().code).toBe("hosts.noResponse");
  expect(down.json().params.detail).toEqual(expect.any(String));
  expect((await api("POST", `/api/sessions/${sid}/stop`, c)).statusCode).toBe(502);
  // Eintrag bleibt erhalten.
  expect(((await api("GET", "/api/sessions", c)).json() as unknown[]).length).toBe(1);
});

test("Terminal auf Fremdhost: ssh -tt mit tmux attach, nicht laufend und nicht erreichbar werden gemeldet", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  const sid = ((await api("GET", "/api/sessions", c)).json() as { id: number }[])[0]!.id;

  let closeInfo: { code: number } | undefined;
  const open = async () => {
    closeInfo = undefined;
    return app.injectWS(`/api/sessions/${sid}/terminal`, { headers: { ...HEADERS, cookie: c } }, { onInit: (w) => w.on("close", (code) => (closeInfo = { code })) });
  };

  const ws = await open();
  await until(() => ptys.length === 1);
  expect(ptys[0]!.file).toBe("ssh");
  expect(ptys[0]!.args).toContain("-tt");
  expect(ptys[0]!.args.slice(-3)).toEqual(["--", "192.0.2.9", "tmux -u attach-session -t '=proj' \\; set-option mouse on"]);
  ws.terminate();
  await until(() => ptys[0]!.killed);

  r.names.clear();
  await open();
  await until(() => closeInfo !== undefined);
  expect(closeInfo!.code).toBe(4409);

  r.down = true;
  await open();
  await until(() => closeInfo !== undefined);
  expect(closeInfo!.code).toBe(4410);
});

test("Host entfernen löscht seine Session-Einträge, die des Pi bleiben", async () => {
  const c = await cookie();
  const id = await addHost(c);
  remoteHost();
  await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  await api("POST", "/api/sessions", c, { name: "lokal" });
  expect((await api("DELETE", `/api/hosts/${id}`, c)).statusCode).toBe(200);
  const rest = (await api("GET", "/api/sessions", c)).json() as { name: string }[];
  expect(rest.map((s) => s.name)).toEqual(["lokal"]);
});

test("Sicherung je Host: Export und Import gelten nur für den gewählten Host", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  await api("POST", "/api/sessions", c, { name: "remote-a", hostId: id });
  await api("POST", "/api/sessions", c, { name: "lokal-a" });

  const exp = (await api("GET", `/api/config/export?host=${id}`, c)).json();
  expect(exp.sessions.map((s: { name: string }) => s.name)).toEqual(["remote-a"]);
  expect((await api("GET", "/api/config/export", c)).json().sessions.map((s: { name: string }) => s.name)).toEqual(["lokal-a"]);
  expect((await api("GET", "/api/config/export?host=99", c)).statusCode).toBe(404);

  // Import auf den Fremdhost: vorhandener Name wird übersprungen, neuer angelegt (ohne zu starten).
  r.names.clear();
  const imp = await api("POST", `/api/config/import?host=${id}`, c, {
    format: "tmux-manager-config", version: 1,
    sessions: [{ name: "remote-a" }, { name: "remote-b" }],
  });
  expect(imp.json().created).toBe(1);
  expect(imp.json().skipped.map((s: { name: string }) => s.name)).toEqual(["remote-a"]);
  expect(imp.json().skipped[0].code).toBe("backup.skipExists");
  r.down = true;
  const impDown = await api("POST", `/api/config/import?host=${id}`, c, { format: "tmux-manager-config", version: 1, sessions: [{ name: "x" }] });
  expect(impDown.statusCode).toBe(502);
  expect(impDown.json().code).toBe("backup.hostUnreachable");
  r.down = false;
  expect(r.commands.some((x) => x.startsWith("tmux new-session") && x.includes("remote-b"))).toBe(false);
});

test("Autostart: Fremdhost-Sessions werden angelegt, ein unerreichbarer Host bricht den Start nicht ab", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  await api("POST", "/api/sessions", c, { name: "auto", hostId: id });
  r.names.clear(); // Host wurde neu gestartet

  const errors: unknown[][] = [];
  const log = { info() {}, error: (...a: unknown[]) => errors.push(a) } as never;
  const cfg = { tmux: fakeTmux, projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() };
  await autostartAll(db, cfg, log, app.remoteSupport);
  expect(r.names.has("auto")).toBe(true);

  r.names.clear();
  r.down = true;
  await autostartAll(db, cfg, log, app.remoteSupport);
  expect(errors.length).toBeGreaterThan(0);
  expect(r.names.size).toBe(0);
});

test("Anführen für die Shell des Fremdhosts", () => {
  expect(shq("a b")).toBe("'a b'");
  expect(shq("it's")).toBe("'it'\\''s'");
  expect(shq("=name")).toBe("'=name'");
});

test("Migration 5: bestehende Sessions bleiben beim Pi (host_id 0), Name ist je Host eindeutig", () => {
  const { DatabaseSync: Db } = { DatabaseSync } as { DatabaseSync: typeof DatabaseSync };
  const old = new Db(":memory:");
  migrate(old, 4);
  old.prepare("INSERT INTO tmux_sessions (name, folder, autostart, resume, started_before, created_at) VALUES ('alt', 'ordner', 1, 0, 1, 5)").run();
  migrate(old);
  const row = old.prepare("SELECT id, host_id, name, folder, autostart, resume, started_before FROM tmux_sessions").get();
  expect(row).toEqual({ id: 1, host_id: 0, name: "alt", folder: "ordner", autostart: 1, resume: 0, started_before: 1 });
  old.prepare("INSERT INTO tmux_sessions (host_id, name, folder, created_at) VALUES (1, 'alt', 'x', 1)").run();
  expect(() => old.prepare("INSERT INTO tmux_sessions (host_id, name, folder, created_at) VALUES (1, 'ALT', 'x', 1)").run()).toThrow();
});

test("Liste: ein langsamer oder toter Fremdhost hält die Liste des Pi nicht auf", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  await api("POST", "/api/sessions", c, { name: "lokal" });

  // Langsamer Host: die Liste kommt nach der Wartezeit zurück, nicht nach der Dauer des Hosts.
  const slow = await buildSlowApp();
  ssh.delayMs = 600;
  const t0 = Date.now();
  const res = await slow.inject({ method: "GET", url: "/api/sessions", headers: { ...HEADERS, cookie: c } });
  expect(Date.now() - t0).toBeLessThan(450);
  const list = res.json() as { hostId: string; status: string }[];
  expect(list.find((s) => s.hostId === "pi")!.status).toBe("läuft");
  expect(list.find((s) => s.hostId === id)!.status).toBe("unbekannt");
  ssh.delayMs = 0;
  await slow.close();

  // Toter Host: der Fehler wird kurz gemerkt, die nächste Abfrage startet kein neues ssh.
  r.down = true;
  await api("GET", "/api/sessions", c);
  const runs = ssh.runs.length;
  const again = (await api("GET", "/api/sessions", c)).json() as { hostId: string; status: string }[];
  expect(ssh.runs.length).toBe(runs);
  expect(again.find((s) => s.hostId === id)!.status).toBe("unbekannt");
  expect(again.find((s) => s.hostId === "pi")!.status).toBe("läuft");
});

test("Fremdhost: vorhandenes Projekt übernehmen prüft den Ordner per test -d, legt nichts an und startet mit --continue", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();

  // Fehlt der Ordner: 409, kein mkdir, kein new-session.
  const missing = await api("POST", "/api/sessions", c, { name: "alt", hostId: id, folderMustExist: true });
  expect(missing.statusCode).toBe(409);
  expect(r.commands.some((x) => x.startsWith("mkdir") || x.startsWith("tmux new-session"))).toBe(false);
  expect(r.commands).toContain("test -d '/home/pi/tmux_projects/alt'");

  r.dirs.add("/home/pi/tmux_projects/alt");
  const ok = await api("POST", "/api/sessions", c, { name: "alt", hostId: id, folderMustExist: true, continueExisting: true });
  expect(ok.statusCode).toBe(201);
  expect(r.commands).toContain(
    "tmux new-session -d -s 'alt' -c '/home/pi/tmux_projects/alt' '/home/pi/.local/bin/claude' '--remote-control' 'alt' '--continue'",
  );
});

// --- Host bearbeiten ---

const EDIT = { name: "Docker", address: "192.0.2.9", port: 22, username: "pi", projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" };

test("Pfade auf Fremdhosts: nur absolut oder mit ~/, einfache Zeichen, keine .. und kein Schrägstrich am Ende", () => {
  for (const bad of ["", "/", "~/", "tmux_projects", "~/a/../b", "/a/./b", "~/a b", "~/a;b", "~/$HOME", "~/a'b", "/a//b", "~/a/", "~", "~/" + "x".repeat(200)]) {
    expect(isValidHostPath(bad), bad).toBe(false);
  }
  for (const good of ["~/tmux_projects", "/srv/projekte", "~/.local/bin/claude", "/opt/claude-1.2/bin/claude"]) expect(isValidHostPath(good), good).toBe(true);
  expect(expandHome("~/x/y", "/home/pi")).toBe("/home/pi/x/y");
  expect(expandHome("/srv/x", "/home/pi")).toBe("/srv/x");
});

test("Prüfskript: Pfade des Hosts werden eingesetzt, ungültige abgelehnt, Vorgaben bleiben", () => {
  expect(remoteScript()).toContain("CP='~/.local/bin/claude'; PD='~/tmux_projects'");
  expect(remoteScript({ claudePath: "/opt/claude/bin/claude", projectsDir: "/srv/p" })).toContain("CP='/opt/claude/bin/claude'; PD='/srv/p'");
  expect(() => remoteScript({ claudePath: "~/x'; rm -rf ~; '" })).toThrow();
  const out = parseRemoteOutput("USER=pi\nHOME=/home/pi\nCLAUDE_PATH=/opt/claude/bin/claude\nPROJ_PATH=/srv/p\nCLAUDE=1\n");
  expect(out.claude.path).toBe("/opt/claude/bin/claude");
  expect(out.user.projectsDir).toBe("/srv/p");
});

test("Host ändern: Name, Benutzer und Pfade; Liste zeigt sie", async () => {
  const c = await cookie();
  const id = await addHost(c);
  expect((await api("GET", "/api/hosts", c)).json()[1]).toMatchObject({ projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" });

  const res = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, name: "Docker 2", username: "alice", projectsDir: "/srv/projekte", claudePath: "/opt/claude/bin/claude" });
  expect(res.statusCode).toBe(200);
  expect((await api("GET", "/api/hosts", c)).json()[1]).toMatchObject({ id, name: "Docker 2", username: "alice", projectsDir: "/srv/projekte", claudePath: "/opt/claude/bin/claude" });
  expect(ssh.scans).toHaveLength(1); // nur der Abruf beim Anlegen: Adresse und Port gleich, kein neuer Fingerabdruck nötig

  expect((await api("PATCH", "/api/hosts/pi", c, EDIT)).statusCode).toBe(400); // Adresse, Port, Benutzer gibt es lokal nicht
  expect((await api("PATCH", "/api/hosts/99", c, EDIT)).statusCode).toBe(404);
  // Vorgabewerte werden als „nicht gesetzt“ gespeichert.
  await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, name: "Docker 2", username: "alice" });
  expect(db.prepare("SELECT projects_dir, claude_path FROM hosts").get()).toEqual({ projects_dir: null, claude_path: null });
});

test("Host ändern: ungültige Angaben, reservierter Name und doppelter Name werden abgelehnt", async () => {
  const c = await cookie();
  const id = await addHost(c);
  await api("POST", "/api/hosts", c, { ...HOST, name: "Zweiter", address: "192.0.2.10" });
  for (const bad of [
    { name: "" }, { name: "Raspberry Pi" }, { name: "pi" }, { address: "-oProxyCommand=x" }, { port: 0 }, { username: "a b" },
    { projectsDir: "relativ" }, { projectsDir: "~/../x" }, { claudePath: "~/a b" }, { claudePath: "/x/;y" },
  ]) {
    const res = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, ...bad });
    expect([400, 409], JSON.stringify(bad)).toContain(res.statusCode);
  }
  expect((await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, name: "zweiter" })).statusCode).toBe(409);
  expect(db.prepare("SELECT name FROM hosts WHERE id = ?").get(Number(id))).toEqual({ name: "Docker" });
});

test("Host ändern: neue Adresse oder neuer Port verlangt einen bestätigten, neu abgerufenen Fingerabdruck", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const before = db.prepare("SELECT known_hosts FROM hosts").get() as { known_hosts: string };
  ssh.scans.length = 0; // der Abruf beim Anlegen zählt hier nicht

  const none = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, address: "192.0.2.20" });
  expect(none.statusCode).toBe(409);
  expect(none.json()).toMatchObject({ code: "hosts.fingerprintRequired", fingerprintRequired: true });
  expect(ssh.scans).toEqual([]);

  const wrong = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, address: "192.0.2.20", fingerprint: "SHA256:falsch" });
  expect(wrong.statusCode).toBe(409);
  expect(db.prepare("SELECT address FROM hosts").get()).toEqual({ address: "192.0.2.9" });

  ssh.keys = [{ type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT, line: `192.0.2.20 ssh-ed25519 ${FAKE_KEY_BLOB}` }];
  const ok = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, address: "192.0.2.20", fingerprint: FAKE_FINGERPRINT });
  expect(ok.statusCode).toBe(200);
  expect(ssh.scans).toContainEqual(["192.0.2.20", 22]);
  const after = db.prepare("SELECT address, known_hosts FROM hosts").get() as { address: string; known_hosts: string };
  expect(after.address).toBe("192.0.2.20");
  expect(after.known_hosts).not.toBe(before.known_hosts);
  expect(after.known_hosts).toContain("192.0.2.20");

  // Ein neuer Port zählt genauso.
  expect((await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, address: "192.0.2.20", port: 2222 })).json().fingerprintRequired).toBe(true);
});

test("Host ändern: Projektordner lässt sich nicht ändern, solange der Host Sessions hat", async () => {
  const c = await cookie();
  const id = await addHost(c);
  remoteHost();
  expect((await api("POST", "/api/sessions", c, { name: "proj", hostId: id })).statusCode).toBe(201);

  const res = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, projectsDir: "/srv/neu" });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: "hosts.projectsDirLockedOne", params: { count: 1 } });
  expect(db.prepare("SELECT projects_dir FROM hosts").get()).toEqual({ projects_dir: null });
  // Der Claude-Pfad und der Name dürfen sich trotzdem ändern.
  expect((await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, name: "Neu", claudePath: "/opt/claude" })).statusCode).toBe(200);
});

test("Host ändern: der SSH-Benutzer lässt sich mit Sessions nur bei absolutem Projektordner ändern (~/ zeigt sonst auf ein anderes Home)", async () => {
  const c = await cookie();
  const id = await addHost(c);
  remoteHost();
  expect((await api("POST", "/api/sessions", c, { name: "proj", hostId: id })).statusCode).toBe(201);

  const res = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, username: "alice" });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: "hosts.sshUserLockedOne", params: { count: 1 } });
  expect(db.prepare("SELECT username, projects_dir FROM hosts").get()).toEqual({ username: "pi", projects_dir: null });

  // Mit absolutem Projektordner (unverändert gesetzt, solange noch keine Session davon abhängt) geht der Wechsel.
  db.prepare("UPDATE hosts SET projects_dir = '/home/pi/tmux_projects'").run();
  const ok = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, username: "alice", projectsDir: "/home/pi/tmux_projects" });
  expect(ok.statusCode).toBe(200);
  expect(db.prepare("SELECT username FROM hosts").get()).toEqual({ username: "alice" });
});

test("Host ändern: das nächste ssh nutzt Benutzer, Pfade und Home-Ordner des neuen Stands", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const r = remoteHost();
  const first = await api("POST", "/api/sessions", c, { name: "eins", hostId: id });
  expect(first.statusCode).toBe(201);
  const userOf = (args: string[]) => args[args.indexOf("-l") + 1];
  expect(userOf(ssh.runs.at(-1)!.args)).toBe("pi");
  expect((await api("DELETE", `/api/sessions/${first.json().id}`, c)).statusCode).toBe(204); // ohne Einträge darf der Projektordner wechseln

  expect((await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, username: "alice", projectsDir: "/srv/projekte", claudePath: "/opt/claude/bin/claude" })).statusCode).toBe(200);
  r.commands.length = 0;
  ssh.runs.length = 0;
  expect((await api("POST", "/api/sessions", c, { name: "zwei", hostId: id })).statusCode).toBe(201);
  expect(ssh.runs.length).toBeGreaterThan(0);
  expect(ssh.runs.map((x) => userOf(x.args))).toEqual(ssh.runs.map(() => "alice"));
  expect(r.commands).toContain("mkdir -p -- '/srv/projekte/zwei'");
  expect(r.commands).toContain("tmux new-session -d -s 'zwei' -c '/srv/projekte/zwei' '/opt/claude/bin/claude' '--remote-control' 'zwei'");
});

test("Host ändern: die Prüfung nutzt den eingestellten Claude-Pfad und Projektordner", async () => {
  const c = await cookie();
  const id = await addHost(c);
  await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, projectsDir: "/srv/p", claudePath: "/opt/claude/bin/claude" });
  ssh.result = { stdout: "USER=pi\nHOME=/home/pi\nCLAUDE_PATH=/opt/claude/bin/claude\nPROJ_PATH=/srv/p\nCLAUDE=1\nPROJ_EXISTS=1\n", stderr: "", code: 0 };
  const info = (await api("GET", `/api/hosts/${id}/info`, c)).json();
  expect(ssh.runs.at(-1)!.input).toContain("CP='/opt/claude/bin/claude'; PD='/srv/p'");
  expect(info).toMatchObject({ claude: { installed: true, path: "/opt/claude/bin/claude" }, user: { projectsDir: "/srv/p", projectsDirExists: true } });
});

test("Host ändern: die gemerkte Prüfung und die Liste der Anzeige werden verworfen", async () => {
  const c = await cookie();
  const id = await addHost(c);
  remoteHost();
  ssh.result = { stdout: "USER=pi\nHOME=/home/pi\n", stderr: "", code: 0 };
  await api("GET", `/api/hosts/${id}/info`, c); // wird 5 s gemerkt
  const n = ssh.runs.length;
  await api("GET", `/api/hosts/${id}/info`, c);
  expect(ssh.runs).toHaveLength(n);
  await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, claudePath: "/opt/claude" });
  await api("GET", `/api/hosts/${id}/info`, c);
  expect(ssh.runs).toHaveLength(n + 1);
});

test("Migration 7: Pfad-Spalten sind NULL für bestehende Hosts", () => {
  const old = new DatabaseSync(":memory:");
  migrate(old, 6);
  old.prepare("INSERT INTO hosts (name, address, port, username, known_hosts, created_at) VALUES ('A', '10.0.0.1', 22, 'pi', 'x', 1)").run();
  migrate(old);
  expect(old.prepare("SELECT projects_dir, claude_path FROM hosts").get()).toEqual({ projects_dir: null, claude_path: null });
});

// --- Host, auf dem die App läuft, bearbeiten ---

const LOCAL_EDIT = { name: "Raspberry Pi", projectsDir: "", claudePath: "" };

test("Lokaler Host ändern: Name, Projektordner und Claude-Pfad gelten sofort und vor der Konfigurationsdatei", async () => {
  const c = await cookie();
  const defaults = (await api("GET", "/api/hosts", c)).json()[0];
  const res = await api("PATCH", "/api/hosts/pi", c, { name: "Pi Wohnzimmer", projectsDir: "/srv/projekte", claudePath: "/opt/claude2" });
  expect(res.statusCode).toBe(200);
  expect((await api("GET", "/api/hosts", c)).json()[0]).toMatchObject({ id: "pi", name: "Pi Wohnzimmer", kind: "local", projectsDir: "/srv/projekte", claudePath: "/opt/claude2" });
  expect((await api("GET", "/api/hosts/pi/info", c)).json().user.projectsDir).toBe("/srv/projekte");

  // Wieder die Vorgaben eintragen: die Einträge in der Datenbank verschwinden, es gilt wieder die Konfigurationsdatei.
  const back = await api("PATCH", "/api/hosts/pi", c, { name: "Raspberry Pi", projectsDir: defaults.projectsDir, claudePath: defaults.claudePath });
  expect(back.statusCode).toBe(200);
  expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'local_%'").all()).toEqual([]);
  expect((await api("GET", "/api/hosts", c)).json()[0]).toEqual(defaults);
});

test("Lokaler Host ändern: eine Session startet mit dem eingetragenen Claude-Pfad", async () => {
  const c = await cookie();
  const cur = (await api("GET", "/api/hosts", c)).json()[0];
  await api("PATCH", "/api/hosts/pi", c, { name: "Raspberry Pi", projectsDir: cur.projectsDir, claudePath: "/opt/claude2" });
  expect((await api("POST", "/api/sessions", c, { name: "neu" })).statusCode).toBe(201);
  expect(fakeTmux.starts.at(-1)).toMatchObject({ argv: ["/opt/claude2", "--remote-control", "neu"] });
});

test("Lokaler Host ändern: ungültige Angaben, belegter Name und Projektordner mit vorhandenen Sessions", async () => {
  const c = await cookie();
  await addHost(c); // „Docker“
  const cur = (await api("GET", "/api/hosts", c)).json()[0];
  const ok = { name: "Raspberry Pi", projectsDir: cur.projectsDir, claudePath: cur.claudePath };
  for (const bad of [{ name: "" }, { name: "pi" }, { name: "docker" }, { projectsDir: "relativ" }, { claudePath: "~/a b" }, { address: "10.0.0.1" }, { port: 22 }, { username: "pi" }, { fingerprint: "x" }]) {
    const res = await api("PATCH", "/api/hosts/pi", c, { ...ok, ...bad });
    expect([400, 409], JSON.stringify(bad)).toContain(res.statusCode);
  }
  expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'local_%'").all()).toEqual([]);

  // Mit Sessions lässt sich der Projektordner nicht ändern, der Name und der Claude-Pfad schon.
  expect((await api("POST", "/api/sessions", c, { name: "eins" })).statusCode).toBe(201);
  const blocked = await api("PATCH", "/api/hosts/pi", c, { ...ok, projectsDir: "/srv/anders" });
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json()).toMatchObject({ code: "hosts.localProjectsDirLockedOne", params: { count: 1 } });
  expect((await api("PATCH", "/api/hosts/pi", c, { ...ok, name: "Pi 2", claudePath: "/opt/c3" })).statusCode).toBe(200);
});

test("Lokaler Host: der neue Name ist für Fremdhosts reserviert, und „Raspberry Pi“ bleibt es auch", async () => {
  const c = await cookie();
  await api("PATCH", "/api/hosts/pi", c, { ...LOCAL_EDIT, name: "Pi Wohnzimmer", projectsDir: (await api("GET", "/api/hosts", c)).json()[0].projectsDir, claudePath: "/opt/claude" });
  expect((await api("POST", "/api/hosts", c, { ...HOST, name: "pi wohnzimmer" })).statusCode).toBe(409);
  expect((await api("POST", "/api/hosts", c, { ...HOST, name: "Raspberry Pi" })).statusCode).toBe(409);
  expect((await api("POST", "/api/hosts", c, HOST)).statusCode).toBe(201);
});

test("Lokaler Host: eine Änderung des Claude-Pfads gilt auch für die Prüfung (Host-Details)", async () => {
  const c = await cookie();
  const cur = (await api("GET", "/api/hosts", c)).json()[0];
  expect((await api("GET", "/api/hosts/pi/info", c)).json().claude.path).toBe("/opt/claude");
  await api("PATCH", "/api/hosts/pi", c, { name: "Raspberry Pi", projectsDir: cur.projectsDir, claudePath: "/opt/neu/claude" });
  expect((await api("GET", "/api/hosts/pi/info", c)).json().claude.path).toBe("/opt/neu/claude");
});

// --- Fehlercodes (Übersetzung im Frontend) ---

const code = (r: { json(): { code?: string } }) => r.json().code;

test("Fehlercodes beim Anlegen und Prüfen: Adresse, Port, Name, Benutzer, Fingerabdruck, doppelter Host", async () => {
  const c = await cookie();
  expect(code(await api("POST", "/api/hosts/scan", c, { address: "a@b", port: 22 }))).toBe("hosts.invalidAddress");
  expect(code(await api("POST", "/api/hosts/scan", c, { address: "192.0.2.9", port: 0 }))).toBe("hosts.invalidPort");
  ssh.keys = [];
  expect(code(await api("POST", "/api/hosts/scan", c, { address: "192.0.2.9", port: 22 }))).toBe("hosts.noSshResponse");
  ssh.keys = [{ type: "ssh-ed25519", fingerprint: FAKE_FINGERPRINT, line: `192.0.2.9 ssh-ed25519 ${FAKE_KEY_BLOB}` }];

  expect(code(await api("POST", "/api/hosts", c, { ...HOST, name: "" }))).toBe("hosts.nameRule");
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, address: "a@b" }))).toBe("hosts.invalidAddress");
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, port: 0 }))).toBe("hosts.invalidPort");
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, username: "a b" }))).toBe("hosts.invalidUsername");
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, name: "Raspberry Pi" }))).toBe("hosts.nameTaken");
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, fingerprint: "SHA256:falsch" }))).toBe("hosts.fingerprintMismatch");
  expect((await api("POST", "/api/hosts", c, HOST)).statusCode).toBe(201);
  expect(code(await api("POST", "/api/hosts", c, { ...HOST, name: "Anderer" }))).toBe("hosts.duplicate");
});

test("Fehlercodes: SSH-Schlüssel nicht verfügbar, Host unbekannt", async () => {
  const c = await cookie();
  ssh.ensureKey = async () => {
    throw new Error("kein Platz");
  };
  const res = await api("GET", "/api/hosts/ssh-key", c);
  expect(res.statusCode).toBe(500);
  expect(res.json()).toMatchObject({ code: "hosts.keyUnavailable", params: { detail: "kein Platz" } });
  expect(code(await api("GET", "/api/hosts/99/info", c))).toBe("hosts.notFound");
  expect(code(await api("DELETE", "/api/hosts/99", c))).toBe("hosts.notFound");
  expect(code(await api("PATCH", "/api/hosts/99", c, EDIT))).toBe("hosts.notFound");
});

test("Fehlercodes beim Ändern eines Fremdhosts", async () => {
  const c = await cookie();
  const id = await addHost(c);
  const patch = async (body: object) => code(await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, ...body }));
  expect(await patch({ name: "" })).toBe("hosts.nameRule");
  expect(await patch({ address: "a@b" })).toBe("hosts.invalidAddress");
  expect(await patch({ port: 0 })).toBe("hosts.invalidPort");
  expect(await patch({ username: "a b" })).toBe("hosts.invalidUsername");
  expect(await patch({ projectsDir: "relativ" })).toBe("hosts.projectsDirRule");
  expect(await patch({ claudePath: "~/a b" })).toBe("hosts.claudePathRule");
  expect(await patch({ name: "pi" })).toBe("hosts.nameTaken");
  expect(code(await api("PATCH", `/api/hosts/${id}`, c, { name: "Docker", projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" }))).toBe("hosts.connectionDataMissing");
  expect(await patch({ address: "192.0.2.20", fingerprint: "SHA256:falsch" })).toBe("hosts.fingerprintMismatch");
  await api("POST", "/api/hosts", c, { ...HOST, name: "Zweiter", address: "192.0.2.10" });
  const second = ((await api("GET", "/api/hosts", c)).json() as { id: string; name: string }[]).find((h) => h.name === "Zweiter")!.id;
  const dup = await api("PATCH", `/api/hosts/${second}`, c, { ...EDIT, name: "Zweiter", address: "192.0.2.9", port: 22, username: "pi", fingerprint: FAKE_FINGERPRINT });
  expect(code(dup)).toBe("hosts.duplicate");
});

test("Fehlercodes: Sperren mit mehreren Sessions nennen die Anzahl (Einzahl und Mehrzahl)", async () => {
  const c = await cookie();
  const id = await addHost(c);
  remoteHost();
  await api("POST", "/api/sessions", c, { name: "eins", hostId: id });
  await api("POST", "/api/sessions", c, { name: "zwei", hostId: id });
  const dir = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, projectsDir: "/srv/neu" });
  expect(dir.json()).toMatchObject({ code: "hosts.projectsDirLockedOther", params: { count: 2 } });
  const user = await api("PATCH", `/api/hosts/${id}`, c, { ...EDIT, username: "alice" });
  expect(user.json()).toMatchObject({ code: "hosts.sshUserLockedOther", params: { count: 2 } });

  await api("POST", "/api/sessions", c, { name: "lokal1" });
  await api("POST", "/api/sessions", c, { name: "lokal2" });
  const cur = (await api("GET", "/api/hosts", c)).json()[0];
  const local = await api("PATCH", "/api/hosts/pi", c, { name: "Raspberry Pi", projectsDir: "/srv/anders", claudePath: cur.claudePath });
  expect(local.json()).toMatchObject({ code: "hosts.localProjectsDirLockedOther", params: { count: 2 } });
});

test("Fehlercodes beim lokalen Host: keine Verbindungsdaten, Name, Pfade", async () => {
  const c = await cookie();
  const cur = (await api("GET", "/api/hosts", c)).json()[0];
  const ok = { name: "Raspberry Pi", projectsDir: cur.projectsDir, claudePath: cur.claudePath };
  const patch = async (body: object) => code(await api("PATCH", "/api/hosts/pi", c, { ...ok, ...body }));
  expect(await patch({ port: 22 })).toBe("hosts.noConnectionData");
  expect(await patch({ name: "" })).toBe("hosts.nameRule");
  expect(await patch({ projectsDir: "relativ" })).toBe("hosts.projectsDirRule");
  expect(await patch({ claudePath: "~/a b" })).toBe("hosts.claudePathRule");
  expect(await patch({ name: "pi" })).toBe("hosts.nameTaken");
});

const UNAVAILABLE: [string, string, number | null, string][] = [
  ["unreachable", "ssh: connect to host 192.0.2.9 port 22: Connection refused", 255, "hosts.unavailableUnreachable"],
  ["Zeitüberschreitung", "", null, "hosts.unavailableTimeout"],
  ["Host-Schlüssel", "Host key verification failed.", 255, "hosts.unavailableHostkey"],
  ["fehlender Schlüssel", "pi@192.0.2.9: Permission denied (publickey).", 255, "hosts.unavailableAuth"],
];
for (const [label, stderr, code, expected] of UNAVAILABLE) {
  test(`Fehlercode: nicht verfügbarer Host (${label}) sperrt das Anlegen einer Session (${expected})`, async () => {
    const c = await cookie();
    const id = await addHost(c);
    const r = remoteHost();
    r.down = true;
    r.downResult = { stdout: "", stderr, code };
    const res = await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe(expected);
    expect(res.json().params).toBeUndefined();
  });
}

test("Fehlercode: Prüfung, die nicht starten kann, meldet hosts.unavailableCheckNotStarted", async () => {
  const c = await cookie();
  const id = await addHost(c);
  ssh.handler = () => {
    throw new Error("boom");
  };
  const info = await api("GET", `/api/hosts/${id}/info`, c);
  expect(info.json()).toMatchObject({ connection: "unreachable", hintCode: "checkNotStarted", hint: "The check could not be started (see log)." });
  const res = await api("POST", "/api/sessions", c, { name: "proj", hostId: id });
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("hosts.unavailableCheckNotStarted");
});

// --- Hardware-Angaben (Dashboard-Zeile) ---

test("parseRemoteOutput übernimmt Modell, Betriebssystem, Kerne und Arbeitsspeicher", () => {
  const info = parseRemoteOutput(
    "USER=pi\nHOME=/home/pi\nHW_MODEL=Raspberry Pi 4 Model B Rev 1.4\nHW_OS=Debian GNU/Linux 12 (bookworm)\nHW_CORES=4\nHW_MEM_KB=8123456\n",
  );
  expect(info.hardware).toEqual({ model: "Raspberry Pi 4 Model B Rev 1.4", os: "Debian GNU/Linux 12 (bookworm)", cores: 4, memMb: 7933 });
});

test("parseRemoteOutput lässt leere und unbrauchbare Hardware-Werte weg", () => {
  expect(parseRemoteOutput("USER=pi\nHOME=/home/pi\nHW_MODEL=\nHW_OS=\nHW_CORES=\nHW_MEM_KB=\n").hardware).toBeUndefined();
  const info = parseRemoteOutput("USER=pi\nHOME=/home/pi\nHW_CORES=abc\nHW_MEM_KB=-5\nHW_OS=Alpine\n");
  expect(info.hardware).toEqual({ os: "Alpine" });
});

test("cleanHardware kürzt Texte, entfernt Steuerzeichen und verwirft Unsinn", () => {
  expect(cleanHardware({ model: `ab\u0000c${"x".repeat(200)}` }).model).toHaveLength(100);
  expect(cleanHardware({ model: `ab\u0000c` }).model).toBe("abc");
  expect(cleanHardware({ cores: 0, memKb: "1.5" })).toEqual({});
  expect(cleanHardware({ memMb: 3900 })).toEqual({ memMb: 3900 });
});

test("das Prüfskript fragt die Hardware nur lesend ab", () => {
  const script = remoteScript();
  for (const key of ["HW_MODEL", "HW_OS", "HW_CORES", "HW_MEM_KB"]) expect(script).toContain(`echo "${key}=`);
});
