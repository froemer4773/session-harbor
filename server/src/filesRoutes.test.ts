import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { buildApp } from "./app.js";
import { maxUploadBytes } from "./config.js";
import { openDb } from "./db.js";
import { FilesError, type FilesErrorCode } from "./filesPath.js";
import { contentDisposition, registerFiles } from "./filesRoutes.js";
import { localFiles } from "./localFiles.js";
import { remoteTarget, type SessionFiles, type SessionTarget } from "./sessionTargets.js";
import { FakeSsh, FakeTmux, readZip, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";
import { upsertUser } from "./users.js";

const PASSWORD = "ein-langes-passwort";
const ORIGIN = { host: "tmux.test", origin: "http://tmux.test" };
const LIMIT = 10;

const addSession = (db: DatabaseSync, name: string, folder: string, hostId = 0) =>
  Number(
    db
      .prepare("INSERT INTO tmux_sessions (name, folder, autostart, resume, started_before, created_at, host_id) VALUES (?, ?, 0, 0, 0, 0, ?)")
      .run(name, folder, hostId).lastInsertRowid,
  );

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Echte HTTP-Anfrage: `inject` kennt weder Verbindungsabbrüche noch die Prüfung von Content-Length. */
function rawRequest(
  app: FastifyInstance,
  method: string,
  url: string,
  headers: http.OutgoingHttpHeaders,
  agent?: http.Agent,
): { req: http.ClientRequest; done: Promise<Answer> } {
  const { port } = app.server.address() as AddressInfo;
  const req = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent });
  const done = new Promise<Answer>((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      res.on("error", reject);
    });
  });
  done.catch(() => {}); // Tests, die selbst abbrechen, werten das Ergebnis nicht aus
  return { req, done };
}

describe("filesRoutes", () => {
  let app: FastifyInstance;
  let projectsDir: string;
  let root: string;
  let base: string; // Adresse der Datei-Schnittstellen der Session
  let headers: Record<string, string>;

  beforeEach(async () => {
    const db = openDb(":memory:");
    await upsertUser(db, "alice", PASSWORD);
    projectsDir = tempProjectsDir();
    root = path.join(projectsDir, "ordner");
    mkdirSync(root);
    base = `/api/sessions/${addSession(db, "demo", "ordner")}/files`;
    app = await buildApp({
      db,
      sessions: { tmux: new FakeTmux(), projectsDir, claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() },
      maxUploadBytes: LIMIT,
    });
    await app.ready();
    const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: ORIGIN, payload: { username: "alice", password: PASSWORD } });
    headers = { ...ORIGIN, cookie: `sid=${login.cookies[0]!.value}` };
  });

  afterEach(async () => {
    await app.close();
    rmSync(projectsDir, { recursive: true, force: true });
  });

  const get = (url: string) => app.inject({ method: "GET", url: base + url, headers });
  const post = (url: string, payload: object) => app.inject({ method: "POST", url: base + url, headers, payload });
  const upload = (query: string, body: string | Buffer, extra: Record<string, string> = {}) =>
    app.inject({
      method: "PUT",
      url: `${base}/upload?${query}`,
      headers: { ...headers, "content-type": "application/octet-stream", ...extra },
      payload: body,
    });
  const put = (rel: string, content = "x") => writeFileSync(path.join(root, rel), content);
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

  /** Erwartet Status und Code und dass die Antwort keinen absoluten Pfad verrät. */
  function expectError(res: { statusCode: number; body: string; json(): any }, status: number, code: string) {
    expect(res.json().code).toBe(code);
    expect(res.statusCode).toBe(status);
    expect(res.body).not.toContain(projectsDir);
    expect(res.json().error).toMatch(/^[\x20-\x7e]+$/); // englischer Rückfalltext
  }

  const ALL_ROUTES = [
    ["GET", ""],
    ["GET", "/download?path=a"],
    ["GET", "/archive?path=a"],
    ["PUT", "/upload?path=&name=a"],
    ["POST", "/mkdir"],
    ["POST", "/rename"],
    ["POST", "/delete"],
  ] as const;

  it("verlangt auf allen Routen eine Anmeldung", async () => {
    for (const [method, url] of ALL_ROUTES) {
      const res = await app.inject({ method, url: base + url, headers: ORIGIN });
      expect(res.statusCode, url).toBe(401);
      expect(res.json().code, url).toBe("common.unauthorized");
    }
  });

  it("lehnt ändernde Anfragen mit fremdem Origin ab", async () => {
    for (const [method, url] of ALL_ROUTES.filter(([m]) => m !== "GET")) {
      const res = await app.inject({ method, url: base + url, headers: { ...headers, origin: "http://evil.test" } });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().code, url).toBe("common.origin");
    }
    expect(readdirSync(root)).toEqual([]);
  });

  it("meldet eine unbekannte Session auf allen Routen", async () => {
    const other = "/api/sessions/999/files";
    const bodies: Record<string, object> = { "/mkdir": { path: "a" }, "/rename": { from: "a", to: "b" }, "/delete": { paths: ["a"] } };
    for (const [method, url] of ALL_ROUTES) {
      const isUpload = method === "PUT";
      const res = await app.inject({
        method,
        url: other + url,
        headers: isUpload ? { ...headers, "content-type": "application/octet-stream" } : headers,
        payload: isUpload ? "x" : bodies[url],
      });
      expectError(res, 404, "files.sessionNotFound");
    }
    expect((await app.inject({ method: "GET", url: "/api/sessions/0/files", headers })).statusCode).toBe(400);
  });

  describe("Liste", () => {
    it("liefert Wurzel und Unterordner", async () => {
      put("a.txt", "abc");
      mkdirSync(path.join(root, "sub"));
      put("sub/b");
      const res = await get("");
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ path: "", skipped: 0, entries: [{ name: "sub", type: "dir" }, { name: "a.txt", type: "file", size: 3 }] });
      expect(res.body).not.toContain(projectsDir);
      expect((await get("?path=sub")).json()).toMatchObject({ path: "sub", entries: [{ name: "b" }] });
    });

    it("lehnt ungültige Pfade ab und meldet Fehlendes", async () => {
      for (const bad of ["../x", "/etc", "a//b", "a%0Ab"]) expectError(await get(`?path=${bad}`), 400, "files.invalidName");
      put("datei");
      expectError(await get("?path=datei"), 409, "files.notADirectory");
      rmSync(root, { recursive: true });
      expectError(await get(""), 404, "files.notFound");
    });
  });

  describe("Download", () => {
    it("liefert Inhalt und Kopfzeilen", async () => {
      const name = 'Über mich #1 "x".md';
      put(name, "hallo");
      const res = await get(`/download?path=${encodeURIComponent(name)}`);
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe("hallo");
      expect(res.headers).toMatchObject({
        "content-type": "application/octet-stream",
        "content-length": "5",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
        "content-disposition": `attachment; filename="_ber mich #1 _x_.md"; filename*=UTF-8''%C3%9Cber%20mich%20%231%20%22x%22.md`,
      });
    });

    it("kodiert den Namen so, dass er die Kopfzeile nicht verlassen kann", () => {
      expect(contentDisposition(`a\r\nb"\\'()*😀`)).toBe(
        `attachment; filename="a__b__'()*_"; filename*=UTF-8''a%0D%0Ab%22%5C%27%28%29%2A%F0%9F%98%80`,
      );
    });

    it("liefert leere Dateien und meldet Fehler", async () => {
      put("leer", "");
      const res = await get("/download?path=leer");
      expect([res.statusCode, res.body, res.headers["content-length"]]).toEqual([200, "", "0"]);

      mkdirSync(path.join(root, "d"));
      writeFileSync(path.join(projectsDir, "geheim"), "geheim");
      symlinkSync(path.join(projectsDir, "geheim"), path.join(root, "aussen"));
      expectError(await get("/download?path=aussen"), 403, "files.outsideRoot");
      expectError(await get("/download?path=d"), 400, "files.isDirectory");
      expectError(await get("/download?path=fehlt"), 404, "files.notFound");
      expectError(await get("/download?path=../geheim"), 400, "files.invalidName");
      expectError(await get("/download?path="), 400, "files.rootForbidden");
    });
  });

  describe("Archiv", () => {
    const names = (res: { rawPayload: Buffer }) => readZip(res.rawPayload).map((e) => e.name);

    it("liefert einen Ordner als ZIP mit seinem Namen", async () => {
      mkdirSync(path.join(root, "Übung", "leer"), { recursive: true });
      put("Übung/a.txt", "hallo");
      const res = await get(`/archive?path=${encodeURIComponent("Übung")}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers).toMatchObject({
        "content-type": "application/zip",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
        "content-disposition": `attachment; filename="_bung.zip"; filename*=UTF-8''%C3%9Cbung.zip`,
      });
      expect(res.headers["content-length"]).toBeUndefined();
      expect(readZip(res.rawPayload).map((e) => [e.name, e.data.toString()])).toEqual([["Übung/a.txt", "hallo"], ["Übung/leer/", ""]]);
    });

    it("nennt das ZIP sonst nach dem Projektordner", async () => {
      put("a");
      put("b");
      const two = await get("/archive?path=b&path=a");
      expect(names(two)).toEqual(["a", "b"]);
      expect(two.headers["content-disposition"]).toContain('filename="ordner.zip"');
      const one = await get("/archive?path=a");
      expect(names(one)).toEqual(["a"]);
      expect(one.headers["content-disposition"]).toContain('filename="ordner.zip"');
    });

    it("lehnt eine leere oder ungültige Auswahl ab und meldet Fehlendes vor dem ersten Byte", async () => {
      put("a");
      expectError(await get("/archive"), 400, "files.invalidName");
      expectError(await get("/archive?path=../x"), 400, "files.invalidName");
      expectError(await get("/archive?path=a&path=../x"), 400, "files.invalidName");
      expectError(await get("/archive?path="), 400, "files.rootForbidden");
      expectError(await get(`/archive?${Array(101).fill("path=a").join("&")}`), 400, "common.badRequest");
      expectError(await get("/archive?path=fehlt"), 404, "files.notFound");
      const res = await get("/archive?path=a&path=fehlt");
      expectError(res, 404, "files.notFound");
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.headers["content-disposition"]).toBeUndefined();
    });
  });

  describe("Upload", () => {
    it("legt an, fragt bei vorhandenem Namen und überschreibt nur auf Wunsch", async () => {
      const res = await upload("path=&name=neu.txt", "eins");
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ name: "neu.txt", size: 4 });
      expectError(await upload("path=&name=neu.txt", "zwei"), 409, "files.exists");
      expectError(await upload("path=&name=neu.txt&overwrite=0", "zwei"), 409, "files.exists");
      expect(read("neu.txt")).toBe("eins");
      expect((await upload("path=&name=neu.txt&overwrite=1", "zwei")).statusCode).toBe(200);
      expect(read("neu.txt")).toBe("zwei");
      mkdirSync(path.join(root, "sub"));
      expect((await upload("path=sub&name=x", "")).json()).toEqual({ name: "x", size: 0 });
      expect(read("sub/x")).toBe("");
    });

    it("lehnt ungültige Namen und Ziele ab", async () => {
      for (const bad of ["a/b", "..", "", ".x.part-abcd"]) {
        expectError(await upload(`path=&name=${encodeURIComponent(bad)}`, "x"), 400, "files.invalidName");
      }
      expectError(await upload("path=fehlt&name=a", "x"), 404, "files.notFound");
      expect((await upload("path=", "x")).statusCode).toBe(400); // Name fehlt
      expect(readdirSync(root)).toEqual([]);
    });

    it("nimmt nur application/octet-stream an", async () => {
      expect((await upload("path=&name=a", "{}", { "content-type": "application/json" })).statusCode).toBe(415);
      expect(readdirSync(root)).toEqual([]);
    });

    it("hält die Obergrenze ein", async () => {
      expect((await upload("path=&name=genau", "x".repeat(LIMIT))).statusCode).toBe(200);
      expectError(await upload("path=&name=a", "x".repeat(LIMIT + 1)), 413, "files.tooLarge");
      expectError(await upload("path=&name=a", "x".repeat(LIMIT + 1), { "content-length": "3" }), 413, "files.tooLarge");
      expect(readdirSync(root)).toEqual(["genau"]);
    });

    it("antwortet über eine echte Verbindung auch dann, wenn der Rest der Daten verworfen wird", async () => {
      await app.listen({ host: "127.0.0.1", port: 0 });
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const big = Buffer.alloc(3 * 1024 * 1024, "x");
      put("da", "alt");
      const h = { ...headers, "content-type": "application/octet-stream" };
      try {
        for (const [query, extra, status] of [
          ["path=&name=a", { "content-length": big.length }, 413], // schon am Kopf erkannt
          ["path=&name=a", { "transfer-encoding": "chunked" }, 413], // erst beim Zählen erkannt
          ["path=&name=da", { "transfer-encoding": "chunked" }, 409],
          ["path=..&name=a", { "transfer-encoding": "chunked" }, 400],
        ] as const) {
          const { req, done } = rawRequest(app, "PUT", `${base}/upload?${query}`, { ...h, ...extra }, agent);
          req.end(big);
          expect((await done).status, query).toBe(status);
        }
        // Dieselbe Verbindung bleibt danach benutzbar.
        const { req, done } = rawRequest(app, "GET", base, headers, agent);
        req.end();
        expect((await done).status).toBe(200);
      } finally {
        agent.destroy();
      }
      expect(readdirSync(root)).toEqual(["da"]);
      expect(read("da")).toBe("alt");
    });

    it("hinterlässt nichts, wenn der Browser die Verbindung abbricht", async () => {
      await app.listen({ host: "127.0.0.1", port: 0 });
      const { req } = rawRequest(app, "PUT", `${base}/upload?path=&name=a`, {
        ...headers,
        "content-type": "application/octet-stream",
        "content-length": 8,
      });
      req.write("halb");
      await vi.waitFor(() => expect(readdirSync(root)).toHaveLength(1)); // Teildatei
      req.destroy();
      await vi.waitFor(() => expect(readdirSync(root)).toEqual([]));
    });
  });

  it("mkdir legt einen Ordner an", async () => {
    expect((await post("/mkdir", { path: "d" })).json()).toEqual({ ok: true });
    expect((await post("/mkdir", { path: "d/e" })).statusCode).toBe(200);
    expect(existsSync(path.join(root, "d", "e"))).toBe(true);
    expectError(await post("/mkdir", { path: "d" }), 409, "files.exists");
    expectError(await post("/mkdir", { path: "" }), 400, "files.rootForbidden");
    expectError(await post("/mkdir", {}), 400, "common.badRequest");
  });

  it("rename benennt um, überschreibt nie und verschiebt keinen Ordner in sich selbst", async () => {
    put("a", "a");
    put("b", "b");
    mkdirSync(path.join(root, "d"));
    expect((await post("/rename", { from: "a", to: "d/a" })).json()).toEqual({ ok: true });
    expect(read("d/a")).toBe("a");
    expectError(await post("/rename", { from: "b", to: "d/a" }), 409, "files.exists");
    expectError(await post("/rename", { from: "d", to: "d/x" }), 400, "files.intoItself");
    expectError(await post("/rename", { from: "b", to: "../b" }), 400, "files.invalidName");
  });

  it("delete löscht mehrere Einträge, prüft vorher alle Pfade", async () => {
    put("a");
    put("bleibt");
    mkdirSync(path.join(root, "d"));
    put("d/x");
    expect((await post("/delete", { paths: ["a", "d"] })).json()).toEqual({ ok: true });
    expect(readdirSync(root)).toEqual(["bleibt"]);
    expectError(await post("/delete", { paths: ["bleibt", "../x"] }), 400, "files.invalidName");
    expectError(await post("/delete", { paths: ["bleibt", ""] }), 400, "files.rootForbidden");
    expectError(await post("/delete", { paths: [] }), 400, "common.badRequest");
    expectError(await post("/delete", { paths: Array(101).fill("bleibt") }), 400, "common.badRequest");
    expect(readdirSync(root)).toEqual(["bleibt"]);
    expectError(await post("/delete", { paths: ["fehlt"] }), 404, "files.notFound");
  });
});

// Mit einer Attrappe der Dateischicht: Fehlerzuordnung, Zählung der Ströme, Abbrüche.
describe("filesRoutes mit Attrappe", () => {
  let app: FastifyInstance;
  let files: Partial<SessionFiles>;
  let folders: string[];
  let filesThrows: Error | undefined;
  let logs: Record<string, any>[];
  const url = "/api/sessions/1/files";

  beforeEach(() => start());

  async function start(idleMs?: number) {
    const db = openDb(":memory:");
    addSession(db, "fern", "ordner", 7);
    addSession(db, "ohne-host", "ordner", 8);
    files = {};
    folders = [];
    filesThrows = undefined;
    logs = [];
    app = Fastify({ logger: { level: "info", stream: { write: (line: string) => void logs.push(JSON.parse(line)) } } });
    registerFiles(app, db, {
      resolve: (host) =>
        host !== 7
          ? undefined
          : ({
              files(folder: string) {
                folders.push(folder);
                if (filesThrows) throw filesThrows;
                return files;
              },
            } as unknown as SessionTarget),
      maxUploadBytes: 1000,
      maxStreams: 2,
      idleMs,
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
  }

  afterEach(() => app.close());

  const status = async (p: string) => (await app.inject({ method: "GET", url: p })).statusCode;

  it("ordnet jedem Fehlercode Status und Code zu, ohne den Text der Dateischicht weiterzugeben", async () => {
    const want: Record<FilesErrorCode, number> = {
      notFound: 404,
      exists: 409,
      outsideRoot: 403,
      invalidName: 400,
      rootForbidden: 400,
      tooLarge: 413,
      tooManyEntries: 413,
      notADirectory: 409,
      isDirectory: 400,
      intoItself: 400,
      ioError: 500,
      hostUnreachable: 502,
    };
    for (const [code, expected] of Object.entries(want)) {
      files.list = async () => {
        throw new FilesError(code as FilesErrorCode, "geheim /srv/absolut");
      };
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, code).toBe(expected);
      expect(res.json().code).toBe(`files.${code}`);
      expect(res.body).not.toContain("/srv");
    }
    files.list = async () => {
      throw new Error("unerwartet /srv/absolut");
    };
    const res = await app.inject({ method: "GET", url });
    expect([res.statusCode, res.json().code]).toEqual([500, "files.ioError"]);
    expect(res.body).not.toContain("/srv");
  });

  it("fängt auch Fehler beim Anlegen der Dateischicht und übergibt nur den gespeicherten Ordner", async () => {
    filesThrows = new FilesError("ioError", "not implemented");
    const res = await app.inject({ method: "GET", url: `${url}?folder=boese` });
    expect([res.statusCode, res.json().code]).toEqual([500, "files.ioError"]);
    expect(folders).toEqual(["ordner"]);
    expect(await status("/api/sessions/2/files")).toBe(404); // Host unbekannt
  });

  it("begrenzt gleichzeitige Ströme und gibt Plätze nach Ende, Fehler und Abbruch frei", async () => {
    const streams: PassThrough[] = [];
    files.read = async () => {
      const stream = new PassThrough();
      stream.write("anfang");
      streams.push(stream);
      return { size: 9, stream };
    };
    let writing = false;
    files.write = async (_rel, stream) => {
      writing = true;
      let size = 0;
      for await (const c of stream) size += (c as Buffer).length;
      return { size };
    };
    const busy = async () => {
      const d = await app.inject({ method: "GET", url: `${url}/download?path=a` });
      expect([d.statusCode, d.json().code]).toEqual([429, "files.busy"]);
    };

    // Ein Download und ein Upload belegen beide Plätze, für beide Arten.
    const down = rawRequest(app, "GET", `${url}/download?path=a`, {});
    down.req.end();
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    const up = rawRequest(app, "PUT", `${url}/upload?path=&name=a`, { "content-type": "application/octet-stream", "content-length": 4 });
    up.req.write("ab");
    await vi.waitFor(() => expect(writing).toBe(true));
    await busy();
    const rejected = await app.inject({
      method: "PUT",
      url: `${url}/upload?path=&name=b`,
      headers: { "content-type": "application/octet-stream" },
      payload: "x",
    });
    expect([rejected.statusCode, rejected.json().code]).toEqual([429, "files.busy"]);

    // Regulär beendet: beide Plätze wieder frei.
    streams[0]!.end("END"); // mit „anfang“ genau die gemeldeten 9 Bytes
    up.req.end("cd");
    expect((await up.done).body).toBe('{"name":"a","size":4}');
    expect((await down.done).body).toBe("anfangEND");

    // Vom Browser abgebrochen: Quelle wird zerstört, der Platz wird frei.
    const a = rawRequest(app, "GET", `${url}/download?path=a`, {});
    const b = rawRequest(app, "GET", `${url}/download?path=a`, {});
    a.req.end();
    b.req.end();
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    await busy();
    a.req.destroy();
    b.req.destroy();
    await vi.waitFor(() => expect(streams.slice(1).every((s) => s.destroyed)).toBe(true));

    // Fehler vor dem Strom und beim Schreiben belegen nichts dauerhaft.
    files.read = async () => {
      throw new FilesError("notFound", "x");
    };
    files.write = async () => {
      throw new FilesError("exists", "x");
    };
    for (let i = 0; i < 3; i++) {
      expect(await status(`${url}/download?path=a`)).toBe(404);
      const res = await app.inject({ method: "PUT", url: `${url}/upload?path=&name=a`, headers: { "content-type": "application/octet-stream" }, payload: "x" });
      expect(res.statusCode).toBe(409);
    }
  });

  it("zerstört die Quelle auch, wenn der Browser schon vor dem Öffnen der Datei weg ist", async () => {
    const stream = new PassThrough();
    let opened!: () => void;
    let started = false;
    files.read = () => {
      started = true;
      return new Promise((resolve) => (opened = () => resolve({ size: 5, stream })));
    };
    const closed = new Promise((resolve) => app.server.once("connection", (socket) => socket.once("close", resolve)));
    const { req } = rawRequest(app, "GET", `${url}/download?path=a`, {}, new http.Agent());
    req.end();
    await vi.waitFor(() => expect(started).toBe(true));
    req.destroy();
    await closed;
    opened();
    await vi.waitFor(() => expect(stream.destroyed).toBe(true));
  });

  it("gibt den Platz frei, wenn der Browser abbricht, während die Dateischicht hängt", async () => {
    let calls = 0;
    const settle: (() => void)[] = [];
    const late = new PassThrough();
    files.read = () => {
      calls++;
      return new Promise((resolve) => settle.push(() => resolve({ size: 5, stream: late })));
    };
    files.write = () => {
      calls++;
      return new Promise(() => {});
    };
    const requests = {
      download: () => rawRequest(app, "GET", `${url}/download?path=a`, {}),
      upload: () => rawRequest(app, "PUT", `${url}/upload?path=&name=a`, { "content-type": "application/octet-stream", "content-length": 4 }),
    };
    for (const [kind, start] of Object.entries(requests)) {
      calls = 0;
      const runs = [start(), start()]; // belegen beide Plätze
      for (const { req } of runs) kind === "upload" ? req.write("ab") : req.end();
      await vi.waitFor(() => expect(calls).toBe(2));
      const read = files.read;
      files.read = async () => ({ size: 1, stream: Readable.from([Buffer.from("x")]) });
      expect(await status(`${url}/download?path=a`), kind).toBe(429);
      for (const { req } of runs) req.destroy();
      await vi.waitFor(async () => expect(await status(`${url}/download?path=a`), kind).toBe(200));
      files.read = read;
    }
    // Eine Quelle, die erst danach kommt, wird trotzdem zerstört.
    settle[0]!();
    await vi.waitFor(() => expect(late.destroyed).toBe(true));
  });

  it("bricht die Verbindung ab, wenn der Strom nach Beginn scheitert oder die Länge nicht stimmt", async () => {
    for (const finish of [(s: PassThrough) => s.destroy(new Error("weg")), (s: PassThrough) => s.end(), (s: PassThrough) => s.end("x".repeat(100))]) {
      const stream = new PassThrough();
      files.read = async () => ({ size: 100, stream });
      const { req, done } = rawRequest(app, "GET", `${url}/download?path=a`, {});
      const started = new Promise((resolve) => req.on("response", resolve));
      req.end();
      stream.write("anfang");
      await started;
      finish(stream);
      await expect(done).rejects.toThrow("aborted");
    }
  });

  it("meldet einen Fehler vor dem ersten Byte als normale Fehlerantwort", async () => {
    files.read = async () => ({
      size: 100,
      stream: new Readable({
        read() {
          this.destroy(new FilesError("hostUnreachable", "ssh /srv/absolut"));
        },
      }),
    });
    const { req, done } = rawRequest(app, "GET", `${url}/download?path=a`, {});
    req.end();
    const res = await done;
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).code).toBe("files.hostUnreachable");
    expect(res.body).not.toContain("/srv");
    expect(res.headers["content-disposition"]).toBeUndefined();
  });

  it("behandelt das Archiv wie einen Download: Obergrenze, Plätze, Abbruch, Protokoll", async () => {
    files.stat = async () => ({ name: "a", type: "file", size: 1, mtime: 0 });
    files.archive = () => new Readable({ read() { this.destroy(new FilesError("tooLarge", "/srv/absolut")); } });
    const big = await app.inject({ method: "GET", url: `${url}/archive?path=a` });
    expect([big.statusCode, big.json().code]).toEqual([413, "files.tooLarge"]);

    const streams: PassThrough[] = [];
    files.archive = () => {
      const stream = new PassThrough();
      stream.write("zip");
      streams.push(stream);
      return stream;
    };
    const runs = [1, 2].map(() => rawRequest(app, "GET", `${url}/archive?path=a&path=b`, {}));
    const started = runs.map((r) => new Promise((resolve) => r.req.on("response", resolve)));
    for (const r of runs) r.req.end();
    await Promise.all(started);
    expect(await status(`${url}/archive?path=a`)).toBe(429);
    runs[0]!.req.destroy();
    await vi.waitFor(() => expect(streams.filter((s) => s.destroyed)).toHaveLength(1));
    streams.find((s) => !s.destroyed)!.end("!");
    expect((await runs[1]!.done).body).toBe("zip!");
    await vi.waitFor(() => expect(logged("archive")).toHaveLength(3));
    const flags = logged("archive").map((l) => [l.path, l.bytes, l.complete]);
    expect(flags).toEqual([["a", 0, false], ["a, b", 3, false], ["a, b", 4, true]]);

    files.archive = () => Readable.from([Buffer.from("x")]);
    expect(await Promise.all([1, 2].map(() => status(`${url}/archive?path=a`)))).toEqual([200, 200]);
    expect((await app.inject({ method: "HEAD", url: `${url}/archive?path=a` })).statusCode).toBe(404);
  });

  const INFO = 30;
  const WARN = 40;
  const octets = { "content-type": "application/octet-stream" };
  const logged = (action: string) => logs.filter((l) => l.action === action);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("vermerkt beim Download, ob alle Bytes ausgeliefert wurden", async () => {
    files.read = async () => ({ size: 6, stream: Readable.from([Buffer.from("anfang")]) });
    const full = rawRequest(app, "GET", `${url}/download?path=a`, {});
    full.req.end();
    await full.done;
    await vi.waitFor(() => expect(logged("download")).toHaveLength(1));
    expect(logged("download")[0]).toMatchObject({ level: INFO, path: "a", bytes: 6, complete: true });

    // Abbruch durch den Browser.
    const stream = new PassThrough();
    stream.write("anf");
    files.read = async () => ({ size: 6, stream });
    const cut = rawRequest(app, "GET", `${url}/download?path=a`, {});
    const started = new Promise((resolve) => cut.req.on("response", resolve));
    cut.req.end();
    await started;
    cut.req.destroy();
    await vi.waitFor(() => expect(logged("download")).toHaveLength(2));
    expect(logged("download")[1]).toMatchObject({ bytes: 3, complete: false });
  });

  it("meldet einen vom Browser abgebrochenen Upload nur als Info", async () => {
    let writing = false;
    files.write = async (_rel, stream) => {
      writing = true;
      for await (const _ of stream);
      return { size: 0 };
    };
    const { req } = rawRequest(app, "PUT", `${url}/upload?path=&name=a`, { ...octets, "content-length": 4 });
    req.write("ab");
    await vi.waitFor(() => expect(writing).toBe(true));
    req.destroy();
    await vi.waitFor(() => expect(logged("upload")).toHaveLength(1));
    expect(logged("upload")[0]).toMatchObject({ level: INFO, path: "a", complete: false });
    expect(logs.filter((l) => l.level > INFO)).toEqual([]);
  });

  describe("Leerlauf", () => {
    const IDLE = 200;
    beforeEach(async () => {
      await app.close();
      await start(IDLE);
    });

    /** Beide Plätze sind frei: zwei Downloads gleichzeitig gelingen. */
    async function expectSlotsFree() {
      files.read = async () => ({ size: 1, stream: Readable.from([Buffer.from("x")]) });
      const codes = await Promise.all([1, 2].map(() => status(`${url}/download?path=a`)));
      expect(codes).toEqual([200, 200]);
    }

    it("beendet Downloads, deren Quelle nichts mehr liefert", async () => {
      const streams: PassThrough[] = [];
      files.read = async () => {
        const stream = new PassThrough();
        stream.write("anfang");
        streams.push(stream);
        return { size: 100, stream };
      };
      const runs = [1, 2].map(() => rawRequest(app, "GET", `${url}/download?path=a`, {}));
      for (const r of runs) r.req.end();
      for (const r of runs) await expect(r.done).rejects.toThrow("aborted");
      await vi.waitFor(() => expect(streams.map((s) => s.destroyed)).toEqual([true, true]));
      expect(logs.filter((l) => l.level === WARN && l.action === "download")).toHaveLength(2);
      await expectSlotsFree();
    });

    it("beendet Downloads, deren Empfänger nichts mehr abnimmt", async () => {
      const size = 64 * 1024 * 1024;
      const stream = new Readable({
        read() {
          this.push(Buffer.alloc(64 * 1024));
        },
      });
      files.read = async () => ({ size, stream });
      const { req } = rawRequest(app, "GET", `${url}/download?path=a`, {});
      req.removeAllListeners("response");
      req.on("response", (res) => {
        res.on("error", () => {});
        res.pause();
      });
      req.end();
      await vi.waitFor(() => expect(stream.destroyed).toBe(true), 5000);
      expect(logged("download").some((l) => l.level === WARN)).toBe(true);
      req.destroy();
      await expectSlotsFree();
    });

    it("beendet stehende Uploads und gibt den Platz auch frei, wenn die Dateischicht hängt", async () => {
      let hang = false;
      files.write = async (_rel, stream) => {
        if (hang) return new Promise(() => {});
        for await (const _ of stream);
        return { size: 0 };
      };
      for (hang of [false, true]) {
        const runs = [1, 2].map(() => rawRequest(app, "PUT", `${url}/upload?path=&name=a`, { ...octets, "content-length": 4 }));
        for (const r of runs) r.req.write("ab");
        for (const r of runs) await expect(r.done).rejects.toThrow();
        await expectSlotsFree();
      }
      expect(logged("upload").filter((l) => l.level === WARN)).toHaveLength(4);
      expect(logs.filter((l) => l.level > WARN)).toEqual([]);
    });

    it("lässt langsame Übertragungen laufen und stört die Verbindung danach nicht", async () => {
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const connections = vi.fn();
      app.server.on("connection", connections);
      try {
        const stream = new PassThrough();
        files.read = async () => ({ size: 8, stream });
        const slow = rawRequest(app, "GET", `${url}/download?path=a`, {}, agent);
        slow.req.end();
        for (let i = 0; i < 8; i++) {
          await sleep(IDLE / 4);
          stream.write("x");
        }
        stream.end();
        expect((await slow.done).body).toBe("xxxxxxxx");
        await sleep(IDLE * 2);
        files.list = async () => ({ entries: [], skipped: 0 });
        const next = rawRequest(app, "GET", url, {}, agent);
        next.req.end();
        expect((await next.done).status).toBe(200);
        expect(connections).toHaveBeenCalledTimes(1);
        expect(logs.filter((l) => l.level >= WARN)).toEqual([]);
      } finally {
        agent.destroy();
      }
    });

    it("hinterlässt keine Teildatei, wenn ein Upload stehen bleibt", async () => {
      const dir = tempProjectsDir();
      try {
        files = localFiles(dir);
        const { req, done } = rawRequest(app, "PUT", `${url}/upload?path=&name=a`, { ...octets, "content-length": 8 });
        req.write("halb");
        await vi.waitFor(() => expect(readdirSync(dir)).toHaveLength(1), { interval: 5 });
        await expect(done).rejects.toThrow();
        await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it("bietet kein HEAD für Downloads an (es würde die ganze Datei lesen)", async () => {
    files.read = vi.fn();
    expect((await app.inject({ method: "HEAD", url: `${url}/download?path=a` })).statusCode).toBe(404);
    expect(files.read).not.toHaveBeenCalled();
  });
});

describe("maxUploadBytes", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("liest MAX_UPLOAD_BYTES und nimmt bei ungültigen Werten die Vorgabe", () => {
    const def = 200 * 1024 * 1024;
    vi.stubEnv("MAX_UPLOAD_BYTES", undefined);
    expect(maxUploadBytes()).toBe(def);
    vi.stubEnv("MAX_UPLOAD_BYTES", " 5000 ");
    expect(maxUploadBytes()).toBe(5000);
    for (const bad of ["", "0", "-1", "1.5", "200MB", "1e9", "99999999999999999999"]) {
      vi.stubEnv("MAX_UPLOAD_BYTES", bad);
      expect(maxUploadBytes(), bad).toBe(def);
    }
  });
});

describe("filesRoutes auf einem nicht erreichbaren Fremdhost", () => {
  it("antwortet mit 502 files.hostUnreachable, ohne Adresse oder Pfad zu verraten", async () => {
    const db = openDb(":memory:");
    addSession(db, "fern", "ordner", 5);
    const ssh = new FakeSsh();
    ssh.result = { stdout: "", stderr: "ssh: connect to host 192.0.2.9 port 22: Connection refused", code: 255 };
    const target = remoteTarget({
      exec: async (c) => ssh.run(["--", "192.0.2.9", c], { timeout: 1000 }),
      spawn: (c) => ssh.spawn(["--", "192.0.2.9", c]),
      attachArgs: async () => ({ file: "ssh", args: [] }),
    });
    const app = Fastify({ logger: false });
    registerFiles(app, db, { resolve: (host) => (host === 5 ? target : undefined), maxUploadBytes: 1000, maxStreams: 2, idleMs: 1000 });
    await app.ready();
    try {
      for (const [method, url] of [["GET", "/api/sessions/1/files"], ["POST", "/api/sessions/1/files/mkdir"]] as const) {
        const res = await app.inject({ method, url, payload: method === "POST" ? { path: "neu" } : undefined });
        expect([res.statusCode, res.json().code], url).toEqual([502, "files.hostUnreachable"]);
        expect(res.body).not.toMatch(/192\.0\.2|Connection|ordner/);
      }
    } finally {
      await app.close();
    }
  });
});

// Host-Dateien. Die „Wurzel“ ist hier ein Wegwerf-Ordner: Kein Test fasst das echte `/` an.
describe("filesRoutes je Host", () => {
  let app: FastifyInstance;
  let root: string;
  let reauthed: boolean;
  const HOST = "/api/hosts/pi/files";

  beforeEach(async () => {
    root = tempProjectsDir();
    reauthed = true;
    app = Fastify();
    app.addHook("onRequest", async (req) => {
      (req as { reauthed?: boolean }).reauthed = reauthed;
    });
    registerFiles(app, openDb(":memory:"), {
      resolve: (host) =>
        host === 0
          ? ({ rootFiles: () => localFiles(root), home: async () => "/home/jemand" } as unknown as SessionTarget)
          : undefined,
      maxUploadBytes: 1000,
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object | string) =>
    app.inject({
      method,
      url,
      ...(typeof payload === "string" ? { headers: { "content-type": "application/octet-stream" } } : {}),
      ...(payload === undefined ? {} : { payload }),
    });

  it("verlangen auf allen Routen die Bestätigung", async () => {
    reauthed = false;
    const calls: ["GET" | "POST" | "PUT", string, (object | string)?][] = [
      ["GET", "/home"],
      ["GET", ""],
      ["GET", "/download?path=a"],
      ["GET", "/archive?path=a"],
      ["PUT", "/upload?path=&name=neu", "x"],
      ["POST", "/mkdir", { path: "neu" }],
      ["POST", "/rename", { from: "a", to: "b" }],
      ["POST", "/delete", { paths: ["a"] }],
    ];
    for (const [method, url, payload] of calls) {
      const res = await call(method, HOST + url, payload);
      expect(res.statusCode, url).toBe(403);
      expect(res.json().code, url).toBe("common.reauth");
    }
    expect(readdirSync(root)).toEqual([]);
  });

  it("arbeiten nach der Bestätigung in der Wurzel des Hosts", async () => {
    expect((await call("GET", `${HOST}/home`)).json()).toEqual({ path: "home/jemand" });
    expect((await call("PUT", `${HOST}/upload?path=&name=neu`, "hallo")).statusCode).toBe(200);
    expect(readFileSync(path.join(root, "neu"), "utf8")).toBe("hallo");
    expect((await call("GET", HOST)).json().entries.map((e: { name: string }) => e.name)).toEqual(["neu"]);
    expect((await call("POST", `${HOST}/delete`, { paths: ["neu"] })).statusCode).toBe(200);
    expect(readdirSync(root)).toEqual([]);
  });

  it("kennen keinen unbekannten Host", async () => {
    for (const id of ["999", "abc", "0"]) {
      const res = await call("GET", `/api/hosts/${id}/files`);
      expect(res.statusCode, id).toBe(404);
      expect(res.json().code, id).toBe("files.hostNotFound");
    }
  });

  it("melden die Wurzel und fehlende Rechte mit eigenen Codes", async () => {
    const res = await call("POST", `${HOST}/delete`, { paths: [""] });
    expect([res.statusCode, res.json().code]).toEqual([400, "files.rootForbiddenHost"]);
    if (process.getuid?.() === 0 || process.platform === "win32") return;
    mkdirSync(path.join(root, "zu"), { mode: 0o000 });
    try {
      const denied = await call("GET", `${HOST}?path=zu`);
      expect([denied.statusCode, denied.json().code]).toEqual([500, "files.ioErrorHost"]);
    } finally {
      chmodSync(path.join(root, "zu"), 0o700);
    }
  });
});
