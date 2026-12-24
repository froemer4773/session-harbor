import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { DockerError, type DockerDriver } from "./dockerDriver.js";
import { DEFAULT_TEMPLATES } from "./dockerDefaults.js";
import type { DockerTemplate } from "./dockerTemplates.js";
import type { HostDeps } from "./host.js";
import type { RunResult } from "./ssh.js";
import { upsertUser } from "./users.js";
import { FAKE_FINGERPRINT, FakeDocker, FakeSsh, FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const HEADERS = { host: "tmux.test", origin: "http://tmux.test" };
const HOST = { name: "Docker", address: "192.0.2.9", port: 22, username: "pi", fingerprint: FAKE_FINGERPRINT };
const GONE = "f".repeat(64);

let db: ReturnType<typeof openDb>;
let fake: FakeDocker;
let ssh: FakeSsh;
let app: FastifyInstance;
const apps: FastifyInstance[] = [];

async function make(opts: { docker?: (n: number) => DockerDriver | undefined; host?: HostDeps } = {}) {
  const a = await buildApp({
    db,
    ssh,
    sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig(), listCacheMs: 0 },
    ...opts,
  });
  await a.ready();
  apps.push(a);
  return a;
}

beforeEach(async () => {
  db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  ssh = new FakeSsh();
  fake = new FakeDocker();
  // Die Attrappe gilt für den Pi (0) und den Host 1; andere Hosts gibt es nicht.
  app = await make({ docker: (n) => (n <= 1 ? fake : undefined) });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const a of apps.splice(0)) await a.close();
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function login(a = app): Promise<string> {
  const res = await a.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: "alice", password: PASSWORD } });
  return `sid=${res.cookies[0]!.value}`;
}
async function confirmed(a = app): Promise<string> {
  const c = await login(a);
  const res = await a.inject({ method: "POST", url: "/api/auth/reauth", headers: { ...HEADERS, cookie: c }, payload: { password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  return c;
}
const api = (method: Method, url: string, c: string, payload?: object, a = app) =>
  a.inject({ method, url, headers: { ...HEADERS, cookie: c }, ...(payload ? { payload } : {}) });

const D = "/api/hosts/pi/docker";
const template = (over: Partial<DockerTemplate> = {}): DockerTemplate => ({
  id: "demo", title: "Demo", containerName: "sh-demo", source: { kind: "image", image: "debian:12" },
  ports: [{ containerPort: 22, label: "SSH", bind: "all" }], env: [], restart: "no", extraOptions: "", ...over,
});
const managed = (over: object = {}) => fake.seed({ name: "sh-pi-os", managed: true, templateId: "pi-os", image: "sessionharbor/pi-os:latest", ...over });

async function finished(jobId: string, c: string, base = D) {
  for (let i = 0; i < 300; i++) {
    const v = (await api("GET", `${base}/jobs/${jobId}`, c)).json();
    if (v.state === "done" || v.state === "error") return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("Auftrag wurde nicht fertig");
}

const ROUTES: [Method, string, object?][] = [
  ["GET", "/api/docker/templates"],
  ["PUT", "/api/docker/templates", { templates: [] }],
  ["DELETE", "/api/docker/templates"],
  ["GET", `${D}/containers`],
  ["GET", `${D}/preview?templateId=pi-os`],
  ["POST", `${D}/deploy`, { templateId: "pi-os" }],
  ["GET", `${D}/jobs/x`],
  ["POST", `${D}/containers/${GONE}/stop`],
  ["POST", `${D}/containers/${GONE}/restart`],
  ["DELETE", `${D}/containers/${GONE}`],
];

// --- Zugang ---

test("jede Route verlangt eine Anmeldung", async () => {
  for (const [method, url, payload] of ROUTES) {
    const res = await app.inject({ method, url, headers: HEADERS, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url}`).toBe(401);
  }
  expect(fake.calls).toEqual([]);
});

test("ändernde Routen lehnen einen fremden Origin ab", async () => {
  const c = await confirmed();
  for (const [method, url, payload] of ROUTES.filter(([m]) => m !== "GET")) {
    const res = await app.inject({ method, url, headers: { host: "tmux.test", origin: "http://boese.example.com", cookie: c }, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url}`).toBe(403);
    expect(res.json().code).toBe("common.origin");
  }
  expect(fake.calls).toEqual([]);
});

test("Vorlagen ändern, Deploy und Entfernen verlangen eine frische Bestätigung", async () => {
  const c = await login();
  const m = managed();
  const cases: [Method, string, object?][] = [
    ["PUT", "/api/docker/templates", { templates: [] }],
    ["DELETE", "/api/docker/templates"],
    ["POST", `${D}/deploy`, { templateId: "pi-os" }],
    ["DELETE", `${D}/containers/${m.id}`],
  ];
  for (const [method, url, payload] of cases) {
    const res = await api(method, url, c, payload);
    expect(res.statusCode, `${method} ${url}`).toBe(403);
    expect(res.json().code).toBe("common.reauth");
  }
  expect(fake.calls).toEqual([]);
  expect((await api("GET", "/api/docker/templates", c)).json().defaults).toBe(true);
});

test("unbekannter Host: 404 auf allen Host-Routen", async () => {
  const c = await confirmed();
  for (const id of ["99", "abc", "01"]) {
    for (const [method, url, payload] of ROUTES.filter(([, u]) => u.startsWith(D))) {
      const res = await api(method, url.replace("/hosts/pi/", `/hosts/${id}/`), c, payload);
      expect(res.statusCode, `${method} ${url} ${id}`).toBe(404);
      expect(res.json().code).toBe("hosts.notFound");
    }
  }
});

// --- Vorlagen ---

test("Vorlagen: Standard, speichern, zurücksetzen", async () => {
  const c = await confirmed();
  const url = "/api/docker/templates";
  expect((await api("GET", url, c)).json()).toEqual({ templates: DEFAULT_TEMPLATES, defaults: true });
  const put = await api("PUT", url, c, { templates: [template()] });
  expect(put.statusCode).toBe(200);
  expect(put.json()).toEqual({ templates: [template()], defaults: false });
  expect((await api("GET", url, c)).json()).toEqual({ templates: [template()], defaults: false });
  // Eine leere eigene Liste ist etwas anderes als „keine eigene Liste“.
  await api("PUT", url, c, { templates: [] });
  expect((await api("GET", url, c)).json()).toEqual({ templates: [], defaults: false });
  const del = await api("DELETE", url, c);
  expect(del.statusCode).toBe(200);
  expect((await api("GET", url, c)).json()).toEqual({ templates: DEFAULT_TEMPLATES, defaults: true });
});

test("Vorlagen: Fehler behalten Code und Parameter, gespeichert wird nichts", async () => {
  const c = await confirmed();
  const put = (templates: unknown) => api("PUT", "/api/docker/templates", c, { templates } as object);
  const badOption = await put([template(), template({ id: "zwei", extraOptions: "--label x=y" })]);
  expect(badOption.statusCode).toBe(400);
  expect(badOption.json()).toMatchObject({ code: "docker.badOption", params: { token: "--label" } });
  const badId = await put([template(), template({ id: "Falsch!" })]);
  expect(badId.statusCode).toBe(400);
  expect(badId.json()).toMatchObject({ code: "docker.template.id", params: { n: 2 } });
  const many = await put(Array.from({ length: 21 }, (_, i) => template({ id: `t${i}` })));
  expect(many.statusCode).toBe(400);
  expect(many.json()).toMatchObject({ code: "docker.templates.tooMany", params: { max: 20 } });
  expect((await api("PUT", "/api/docker/templates", c, {})).statusCode).toBe(400);
  expect((await api("GET", "/api/docker/templates", c)).json().defaults).toBe(true);
});

test("Vorlagen: eine volle Liste mit großen Dockerfiles passt durch die Größengrenze", async () => {
  const c = await confirmed();
  const dockerfile = "FROM debian:12\n" + "ä".repeat(19_000);
  const env = Array.from({ length: 30 }, (_, i) => ({ name: `V${i}`, value: "x".repeat(1000) }));
  const templates = Array.from({ length: 20 }, (_, i) => template({ id: `t${i}`, source: { kind: "dockerfile", dockerfile }, env }));
  expect((await api("PUT", "/api/docker/templates", c, { templates })).statusCode).toBe(200);
});

// --- Liste ---

test("Liste zeigt fremde und verwaltete Container", async () => {
  const c = await login();
  const foreign = fake.seed({ name: "fremd" });
  const own = managed();
  const res = await api("GET", `${D}/containers`, c);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ containers: [foreign, own].map((x) => JSON.parse(JSON.stringify(x))) });
  expect(res.json().containers.map((x: { managed: boolean }) => x.managed)).toEqual([false, true]);
});

test("Liste: 3 s zwischengespeichert, je Host, eine ändernde Anfrage leert den Speicher", async () => {
  const c = await login();
  const own = managed();
  const lists = () => fake.calls.filter((x) => x === "list").length;
  await Promise.all([api("GET", `${D}/containers`, c), api("GET", `${D}/containers`, c)]);
  await api("GET", `${D}/containers`, c);
  expect(lists()).toBe(1);
  await api("GET", "/api/hosts/1/docker/containers", c);
  expect(lists()).toBe(2);
  expect((await api("POST", `${D}/containers/${own.id}/stop`, c)).statusCode).toBe(200);
  expect((await api("GET", `${D}/containers`, c)).json().containers[0].state).toBe("exited");
  expect(lists()).toBe(3);
  await api("GET", "/api/hosts/1/docker/containers", c);
  expect(lists()).toBe(3);
  const now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now + 3500);
  await api("GET", `${D}/containers`, c);
  expect(lists()).toBe(4);
});

test("Fehler von Docker werden zu 502/504 mit Code, der Text des Hosts bleibt auf dem Server", async () => {
  const c = await login();
  const spy = vi.spyOn(fake, "list");
  for (const [code, status] of [["docker.unreachable", 502], ["docker.timeout", 504], ["docker.failed", 502]] as const) {
    spy.mockRejectedValueOnce(new DockerError(code, "geheimer Hosttext"));
    const res = await api("GET", "/api/hosts/1/docker/containers", c);
    expect(res.statusCode).toBe(status);
    expect(res.json().code).toBe(code);
    expect(res.body).not.toContain("geheim");
  }
  // Ein Fehler wird nicht gemerkt.
  expect((await api("GET", "/api/hosts/1/docker/containers", c)).statusCode).toBe(200);
});

test("andere Fehler werden zu docker.failed, der Text steht nur im Log des Servers", async () => {
  const c = await confirmed();
  const own = managed();
  const error = vi.spyOn(app.log, "error");
  const boom = () => Promise.reject(new Error("secret detail"));
  vi.spyOn(fake, "list").mockImplementation(boom);
  vi.spyOn(fake, "inspect").mockImplementation(boom);
  for (const [method, url] of [["GET", ""], ["POST", `/${own.id}/stop`], ["DELETE", `/${own.id}`]] as const) {
    const res = await api(method, `${D}/containers${url}`, c);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "The Docker command failed.", code: "docker.failed" });
  }
  expect(error).toHaveBeenCalledTimes(3);
  expect(error.mock.calls[0]![0]).toMatchObject({ action: "list", host: "0", err: { message: "secret detail" } });
  // Ein kaputter Host-Zugang (vor dem Docker-Aufruf) wird genauso behandelt.
  const a = await make({ docker: () => { throw new Error("secret detail"); } });
  const res = await api("GET", `${D}/preview?templateId=pi-os`, await login(a), undefined, a);
  expect(res.statusCode).toBe(502);
  expect(res.body).not.toContain("secret");
});

test("Fehler bei inspect, stop, restart, remove: 504/502 und Warnung ohne Meldung", async () => {
  const c = await confirmed();
  const own = managed();
  const warn = vi.spyOn(app.log, "warn");
  const url = `${D}/containers/${own.id}`;
  const cases = [["inspect", "POST", `${url}/stop`, "stop"], ["stop", "POST", `${url}/stop`, "stop"], ["restart", "POST", `${url}/restart`, "restart"], ["remove", "DELETE", url, "remove"]] as const;
  for (const [call, method, u, action] of cases) {
    for (const [code, status] of [["docker.timeout", 504], ["docker.unreachable", 502]] as const) {
      const spy = vi.spyOn(fake, call).mockRejectedValueOnce(new DockerError(code, "geheimer Hosttext"));
      const res = await api(method, u, c);
      spy.mockRestore();
      expect(res.statusCode, `${call} ${code}`).toBe(status);
      expect(res.json().code).toBe(code);
      expect(warn.mock.calls.at(-1)![0]).toMatchObject({ action, host: "0", container: own.id, result: code });
    }
  }
  expect(JSON.stringify(warn.mock.calls)).not.toContain("geheim");
  expect(fake.containers).toHaveLength(1);
});

// --- Vorschau und Deploy ---

test("Vorschau: Befehl, Warnungen, unbekannte Vorlage 404; Docker wird nicht gefragt", async () => {
  const c = await login();
  const res = await api("GET", `${D}/preview?templateId=pi-os`, c);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ dangerous: true, exposed: true });
  expect(res.json().command).toMatch(/^docker run -d --name /);
  const none = await api("GET", `${D}/preview?templateId=nix`, c);
  expect(none.statusCode).toBe(404);
  expect(none.json().code).toBe("docker.templateNotFound");
  const missing = await api("GET", `${D}/preview`, c);
  expect(missing.statusCode).toBe(400);
  expect(missing.json().code).toBe("common.badRequest");
  expect(fake.calls).toEqual([]);
});

test("Deploy läuft bis done, das Passwort gibt es genau einmal", async () => {
  const c = await confirmed();
  await api("GET", `${D}/containers`, c);
  const res = await api("POST", `${D}/deploy`, c, { templateId: "pi-os" });
  expect(res.statusCode).toBe(202);
  const { jobId } = res.json();
  await vi.waitFor(() => expect(fake.calls.some((x) => x.startsWith("exec:"))).toBe(true));
  // HEAD darf das Einmal-Passwort nicht verbrauchen.
  await app.inject({ method: "HEAD", url: `${D}/jobs/${jobId}`, headers: { ...HEADERS, cookie: c } });
  // Ein anderer Host sieht den Auftrag nicht.
  const other = await api("GET", `/api/hosts/1/docker/jobs/${jobId}`, c);
  expect(other.statusCode).toBe(404);
  expect(other.json().code).toBe("docker.jobNotFound");
  const view = await finished(jobId, c);
  expect(view).toMatchObject({ state: "done", secret: { user: "pi" } });
  expect(view.secret.password.length).toBeGreaterThanOrEqual(16);
  expect((await api("GET", `${D}/jobs/${jobId}`, c)).json()).not.toHaveProperty("secret");
  // Der neue Container steht sofort in der Liste, obwohl sie vorher zwischengespeichert war.
  const { containers } = (await api("GET", `${D}/containers`, c)).json();
  expect(containers).toHaveLength(1);
  expect(containers[0]).toMatchObject({ managed: true, templateId: "pi-os" });
});

test("Host geändert: Aufträge bleiben; Host entfernt: Aufträge sind weg", async () => {
  let there = true;
  const a = await make({ docker: () => (there ? fake : undefined) });
  const c = await confirmed(a);
  const { id: host } = (await api("POST", "/api/hosts", c, HOST, a)).json();
  const base = `/api/hosts/${host}/docker`;
  const { jobId } = (await api("POST", `${base}/deploy`, c, { templateId: "client-host" }, a)).json();
  const job = () => api("GET", `${base}/jobs/${jobId}`, c, undefined, a);
  await vi.waitFor(async () => expect((await job()).json().state).toBe("done"));
  const patch = { name: "Neu", address: HOST.address, port: 22, username: "pi", projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" };
  expect((await api("PATCH", `/api/hosts/${host}`, c, patch, a)).statusCode).toBe(200);
  expect((await job()).statusCode).toBe(200);
  there = false;
  expect((await api("DELETE", `/api/hosts/${host}`, c, undefined, a)).statusCode).toBe(200);
  there = true; // als wäre dieselbe Nummer neu vergeben
  expect((await job()).json().code).toBe("docker.jobNotFound");
});

test("Deploy mit SSH-Schlüssel nutzt den Schlüssel der App", async () => {
  const c = await confirmed();
  const { jobId } = (await api("POST", `${D}/deploy`, c, { templateId: "client-host" })).json();
  expect((await finished(jobId, c)).state).toBe("done");
  expect(fake.inputs.map((i) => i.input)).toContain("ssh-ed25519 AAAAFAKEKEY session-harbor\n");
});

test("Deploy: doppelt 409, unbekannte Vorlage 404, unbekannter Auftrag 404", async () => {
  const c = await confirmed();
  fake.hold();
  const first = await api("POST", `${D}/deploy`, c, { templateId: "pi-os" });
  expect(first.statusCode).toBe(202);
  const second = await api("POST", `${D}/deploy`, c, { templateId: "pi-os" });
  expect(second.statusCode).toBe(409);
  expect(second.json().code).toBe("docker.busy");
  fake.release();
  expect((await finished(first.json().jobId, c)).state).toBe("done");
  expect(fake.containers).toHaveLength(1);
  const none = await api("POST", `${D}/deploy`, c, { templateId: "nix" });
  expect(none.statusCode).toBe(404);
  expect(none.json().code).toBe("docker.templateNotFound");
  const job = await api("GET", `${D}/jobs/nix`, c);
  expect(job.statusCode).toBe(404);
  expect(job.json().code).toBe("docker.jobNotFound");
});

// --- Verwalten ---

test("Stoppen und Neu starten eigener Container brauchen keine frische Bestätigung", async () => {
  const c = await login();
  const own = managed();
  expect((await api("POST", `${D}/containers/${own.id}/stop`, c)).statusCode).toBe(200);
  expect(own.state).toBe("exited");
  expect((await api("POST", `${D}/containers/${own.id}/restart`, c)).statusCode).toBe(200);
  expect(own.state).toBe("running");
  // Der Marker wird vor jeder Aktion frisch geprüft.
  expect(fake.calls).toEqual([`inspect:${own.id}`, `stop:${own.id}`, `inspect:${own.id}`, `restart:${own.id}`]);
});

test("Aktionen laufen auf der vollen ID aus inspect, nicht auf dem Text aus dem Browser", async () => {
  const c = await confirmed();
  const full = "abcdef012345" + "0".repeat(52);
  managed({ id: full });
  const short = `${D}/containers/${full.slice(0, 12)}`;
  for (const [method, url] of [["POST", `${short}/stop`], ["POST", `${short}/restart`], ["DELETE", short]] as const) {
    expect((await api(method, url, c)).statusCode).toBe(200);
  }
  expect(fake.calls.filter((x) => !x.startsWith("inspect:"))).toEqual([`stop:${full}`, `restart:${full}`, `remove:${full}`]);
});

test("fremde, unbekannte und ungültige Container: keine Aktion", async () => {
  const c = await confirmed();
  const foreign = fake.seed({ name: "fremd" });
  const cases: [string, number, string][] = [
    [foreign.id, 403, "docker.notManaged"],
    [GONE, 404, "docker.notFound"],
    ["fremd", 400, "docker.badId"],
    ["-f", 400, "docker.badId"],
  ];
  for (const [cid, status, code] of cases) {
    for (const [method, url] of [["POST", `/${cid}/stop`], ["POST", `/${cid}/restart`], ["DELETE", `/${cid}?image=1`]] as const) {
      const res = await api(method, `${D}/containers${url}`, c);
      expect(res.statusCode, `${method} ${url}`).toBe(status);
      expect(res.json().code).toBe(code);
    }
  }
  expect(fake.calls.filter((x) => !x.startsWith("inspect:"))).toEqual([]);
  expect(fake.containers).toHaveLength(1);
});

test("Entfernen: Image nur auf Wunsch und nur eigene Images", async () => {
  const c = await confirmed();
  const tag = "sessionharbor/pi-os:latest";
  fake.images.add(tag).add("debian:12");
  const del = async (id: string, query = "") => {
    const res = await api("DELETE", `${D}/containers/${id}${query}`, c);
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  expect(await del(managed().id)).toEqual({ imageKept: false });
  expect(await del(managed().id, "?image=0")).toEqual({ imageKept: false });
  expect(fake.images.has(tag)).toBe(true);
  expect(await del(managed().id, "?image=1")).toEqual({ imageKept: false });
  expect(fake.calls).toContain(`removeImage:${tag}`);
  expect(fake.images.has(tag)).toBe(false);
  expect(await del(managed({ image: "debian:12" }).id, "?image=1")).toEqual({ imageKept: true });
  expect(fake.images.has("debian:12")).toBe(true);
  // Docker lehnt ab (in Benutzung) oder fällt aus: Der Container ist trotzdem weg, das Image bleibt.
  expect(await del(managed().id, "?image=1")).toEqual({ imageKept: true });
  vi.spyOn(fake, "removeImage").mockRejectedValueOnce(new DockerError("docker.timeout", "x"));
  expect(await del(managed().id, "?image=1")).toEqual({ imageKept: true });
  expect(fake.containers).toEqual([]);
  expect((await api("DELETE", `${D}/containers/${GONE}?image=2`, c)).statusCode).toBe(400);
});

test("Vorlage gelöscht: Container bleibt mit roher Vorlagen-ID sichtbar und verwaltbar", async () => {
  const c = await confirmed();
  const own = managed();
  await api("PUT", "/api/docker/templates", c, { templates: [] });
  expect((await api("GET", `${D}/containers`, c)).json().containers[0]).toMatchObject({ managed: true, templateId: "pi-os" });
  expect((await api("POST", `${D}/containers/${own.id}/stop`, c)).statusCode).toBe(200);
});

test("Protokoll: Benutzer, Host und Ergebnis, aber kein Passwort und kein Dockerfile", async () => {
  const c = await confirmed();
  const info = vi.spyOn(app.log, "info");
  const { jobId } = (await api("POST", `${D}/deploy`, c, { templateId: "pi-os" })).json();
  const view = await finished(jobId, c);
  await api("POST", `${D}/containers/${view.container.id}/stop`, c);
  const text = JSON.stringify(info.mock.calls);
  expect(text).toContain(view.container.id);
  expect(text).toContain('"template":"pi-os"');
  expect(text).toContain('"ip":"127.0.0.1"');
  expect(text).toContain('"result":"ok"');
  // Der Host steht überall in derselben Form (Nummer als Text, 0 = dieser Pi).
  // Fastifys eigene Zeilen je Anfrage laufen über denselben Logger und zählen nicht.
  const own = (info.mock.calls as unknown as [{ host?: unknown }, string][]).filter(([, msg]) => /^docker/i.test(msg));
  expect(own.length).toBeGreaterThan(4);
  for (const [entry] of own) expect(entry.host).toBe("0");
  expect(text).not.toContain(view.secret.password);
  expect(text).not.toContain("FROM ");
});

// --- Anbindung an die Hosts (ohne eingesetzten Treiber) ---

const hostDeps = (docker: string | undefined, infoError?: string): HostDeps => ({
  run: async (_file, args) => {
    if (args[0] === "info" && infoError) throw Object.assign(new Error("exit 1"), { stderr: infoError });
    return { stdout: "x" };
  },
  findExecutable: (name) => (name === "docker" ? docker : undefined),
  claudeBin: "/opt/claude",
  projectsDir: "/nonexistent",
  user: () => ({ name: "pi", home: "/home/pi" }),
});

test("Pi: Docker fehlt oder ist nicht nutzbar → 409 mit Grund als Code, ohne Text des Hosts", async () => {
  for (const [deps, reason] of [
    [hostDeps(undefined), "notInstalled"],
    [hostDeps("/nonexistent/docker", "permission denied: /geheim"), "dockerPermission"],
  ] as const) {
    const a = await make({ host: deps });
    const c = await confirmed(a);
    for (const [method, url, payload] of ROUTES.filter(([, u]) => /containers|deploy/.test(u))) {
      const res = await api(method, url, c, payload, a);
      expect(res.statusCode, `${method} ${url}`).toBe(409);
      expect(res.json()).toMatchObject({ code: "docker.notUsable", params: { reason } });
      expect(res.body).not.toContain("geheim");
    }
  }
});

test("Pi: nutzbares Docker wird mit dem gefundenen Pfad gestartet", async () => {
  // Der Pfad existiert nicht, es läuft also nie ein echtes Docker: execFile meldet ENOENT.
  const a = await make({ host: hostDeps("/nonexistent/docker") });
  const res = await api("GET", `${D}/containers`, await login(a), undefined, a);
  expect(res.statusCode).toBe(502);
  expect(res.json().code).toBe("docker.unreachable");
});

test("Fremdhost: Prüfung und Befehle laufen über ssh", async () => {
  const a = await make();
  const c = await confirmed(a);
  let check: RunResult = { stdout: "USER=pi\nHOME=/home/pi\nDOCKER_PATH=/usr/bin/docker\nDOCKER_RC=0\n", stderr: "", code: 0 };
  const id = "a".repeat(64);
  ssh.handler = (command) => (command === "sh -s" ? check : { stdout: `${id}\tweb\timg:1\trunning\tUp\t\t\t\n`, stderr: "", code: 0 });
  const { id: host } = (await api("POST", "/api/hosts", c, HOST, a)).json();
  const list = () => api("GET", `/api/hosts/${host}/docker/containers`, c, undefined, a);
  const ok = await list();
  expect(ok.statusCode).toBe(200);
  expect(ok.json().containers).toMatchObject([{ id, name: "web", managed: false }]);
  expect(ssh.runs.at(-1)!.args.at(-1)).toMatch(/^docker 'ps' '-a'/);
  expect(ssh.runs.at(-1)!.args).toContain("StrictHostKeyChecking=yes");

  // Eine Änderung am Host (z. B. anderer SSH-Benutzer) verwirft die gemerkte Liste.
  const calls = () => ssh.runs.filter((r) => r.args.at(-1)!.startsWith("docker ")).length;
  await list();
  expect(calls()).toBe(1);
  const patch = { name: "Docker", address: HOST.address, port: 22, username: "anna", projectsDir: "~/tmux_projects", claudePath: "~/.local/bin/claude" };
  expect((await api("PATCH", `/api/hosts/${host}`, c, patch, a)).statusCode).toBe(200);
  await list();
  expect(calls()).toBe(2);

  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  now += 6000;
  check = { stdout: "DOCKER_PATH=/usr/bin/docker\nDOCKER_RC=1\nDOCKER_ERR=permission denied geheim\n", stderr: "", code: 0 };
  const denied = await list();
  expect(denied.statusCode).toBe(409);
  expect(denied.json()).toMatchObject({ code: "docker.notUsable", params: { reason: "dockerPermission" } });
  now += 6000;
  check = { stdout: "", stderr: "Connection refused", code: 255 };
  const down = await list();
  expect(down.statusCode).toBe(409);
  expect(down.json().code).toBe("hosts.unavailableUnreachable");
});

test("Fremdhost: Schlüssel der App nicht verfügbar → 502 statt eines Fehlertexts", async () => {
  const a = await make();
  const c = await confirmed(a);
  ssh.handler = () => ({ stdout: "DOCKER_PATH=/usr/bin/docker\nDOCKER_RC=0\n", stderr: "", code: 0 });
  const { id: host } = (await api("POST", "/api/hosts", c, HOST, a)).json();
  expect((await api("GET", `/api/hosts/${host}/info`, c, undefined, a)).json().docker.usable).toBe(true);
  vi.spyOn(ssh, "ensureKey").mockRejectedValue(new Error("/geheimer/pfad"));
  const res = await api("GET", `/api/hosts/${host}/docker/containers`, c, undefined, a);
  expect(res.statusCode).toBe(502);
  expect(res.json().code).toBe("docker.unreachable");
  expect(res.body).not.toContain("geheim");
});
