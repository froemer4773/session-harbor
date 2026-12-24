import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { buildApp } from "./app.js";
import { openDb } from "./db.js";
import { upsertUser } from "./users.js";
import { getLoginMode, switchLoginMode } from "./loginMode.js";
import { FakePty, FakeTmux, tempClaudeConfig, tempProjectsDir } from "./testSupport.js";

const PASSWORD = "ein-langes-passwort";
const ORIGIN = "http://tmux.test";
const HEADERS = { host: "tmux.test", origin: ORIGIN };

const b64 = (b: Uint8Array) => isoBase64URL.fromBuffer(b as never);
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

// Software-Authenticator: erzeugt gültige WebAuthn-Antworten (ES256, Attestation "none").
class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  private readonly privateKey: KeyObject;
  private readonly x: Buffer;
  private readonly y: Buffer;
  counter = 0;

  constructor(private readonly rpId = "tmux.test") {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    const jwk = publicKey.export({ format: "jwk" });
    this.x = Buffer.from(jwk.x!, "base64url");
    this.y = Buffer.from(jwk.y!, "base64url");
  }

  get id(): string {
    return b64(this.credentialId);
  }

  create(challenge: string, origin = ORIGIN) {
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, this.x],
        [-3, this.y],
      ]),
    );
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.credentialId.length);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([
      sha256(this.rpId),
      Buffer.from([0x45]), // UP | UV | AT
      counter,
      Buffer.alloc(16), // aaguid
      idLen,
      this.credentialId,
      cose,
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as never,
    );
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientDataJSON),
        attestationObject: b64(attestationObject),
        transports: ["internal"],
      },
    };
  }

  get(challenge: string, opts: { origin?: string; counter?: number } = {}) {
    this.counter = opts.counter ?? this.counter + 1;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([0x05]), counter]); // UP | UV
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge,
        origin: opts.origin ?? ORIGIN,
        crossOrigin: false,
      }),
    );
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientDataJSON),
        authenticatorData: b64(authData),
        signature: b64(signature),
      },
    };
  }
}

let app: FastifyInstance;
let db: ReturnType<typeof openDb>;

beforeEach(async () => {
  db = openDb(":memory:");
  await upsertUser(db, "alice", PASSWORD);
  app = await buildApp({
    db,
    // Nie eine echte Shell starten (auch nicht beim Testen der Shell-Bestätigung).
    spawnPty: async () => new FakePty(),
    sessions: {
      tmux: new FakeTmux(),
      projectsDir: tempProjectsDir(),
      claudeBin: "/opt/claude",
      claudeConfigFile: tempClaudeConfig(),
    },
  });
  await app.ready();
  return async () => {
    await app.close();
  };
});

async function post(url: string, payload: unknown, cookie?: string, headers = HEADERS) {
  return app.inject({
    method: "POST",
    url,
    headers: cookie ? { ...headers, cookie } : headers,
    payload: payload as object,
  });
}

async function passwordCookie(): Promise<string> {
  const res = await post("/api/auth/login", { username: "alice", password: PASSWORD });
  expect(res.statusCode).toBe(200);
  return `sid=${res.cookies[0]!.value}`;
}

// Registriert einen Passkey (mit Passwort-Sitzung) und gibt den Authenticator zurück.
async function registerPasskey(cookie: string, name?: string): Promise<SoftAuthenticator> {
  const auth = new SoftAuthenticator();
  const opts = await post("/api/auth/passkey/register/options", {}, cookie);
  expect(opts.statusCode).toBe(200);
  const { challengeId, options } = opts.json();
  const res = await post(
    "/api/auth/passkey/register/verify",
    { challengeId, response: auth.create(options.challenge), ...(name ? { name } : {}) },
    cookie,
  );
  expect(res.statusCode).toBe(201);
  return auth;
}

async function loginOptions() {
  const res = await post("/api/auth/passkey/login/options", {});
  expect(res.statusCode).toBe(200);
  return res.json() as { challengeId: string; options: { challenge: string; rpId: string } };
}

test("Optionen für die Anmeldung sind ohne Sitzung erreichbar und fordern Nutzerprüfung", async () => {
  const { options } = await loginOptions();
  expect(options.rpId).toBe("tmux.test");
  expect(options.challenge.length).toBeGreaterThan(20);
});

test("Registrieren und Verwalten verlangt eine Sitzung", async () => {
  expect((await post("/api/auth/passkey/register/options", {})).statusCode).toBe(401);
  expect((await post("/api/auth/passkey/register/verify", { challengeId: "x", response: {} })).statusCode).toBe(401);
  expect((await app.inject({ method: "GET", url: "/api/auth/passkeys" })).statusCode).toBe(401);
  expect((await app.inject({ method: "DELETE", url: "/api/auth/passkeys/abc", headers: HEADERS })).statusCode).toBe(401);
});

test("Passkey registrieren, auflisten und damit anmelden", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie, "Handy");

  const list = await app.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } });
  expect(list.json()).toEqual([
    { id: auth.id, name: "Handy", createdAt: expect.any(Number), lastUsedAt: null },
  ]);

  const { challengeId, options } = await loginOptions();
  const res = await post("/api/auth/passkey/login/verify", {
    challengeId,
    response: auth.get(options.challenge),
  });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ username: "alice" });
  const sid = res.cookies.find((c) => c.name === "sid");
  expect(sid?.httpOnly).toBe(true);
  expect(sid?.sameSite).toBe("Strict");

  const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: `sid=${sid!.value}` } });
  expect(me.statusCode).toBe(200);

  const after = await app.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } });
  expect(after.json()[0].lastUsedAt).toEqual(expect.any(Number));
});

test("Der Standardname eines Passkeys enthält das Datum", async () => {
  const cookie = await passwordCookie();
  await registerPasskey(cookie);
  const list = await app.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } });
  expect(list.json()[0].name).toMatch(/^Passkey vom \d{4}-\d{2}-\d{2}$/);
});

test("Derselbe Passkey lässt sich nicht doppelt registrieren", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const opts = await post("/api/auth/passkey/register/options", {}, cookie);
  const { challengeId, options } = opts.json();
  expect(options.excludeCredentials).toEqual([expect.objectContaining({ id: auth.id })]);
  const res = await post(
    "/api/auth/passkey/register/verify",
    { challengeId, response: auth.create(options.challenge) },
    cookie,
  );
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("passkeys.alreadyRegistered");
});

test("Eine Herausforderung gilt nur einmal", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const { challengeId, options } = await loginOptions();
  const response = auth.get(options.challenge);
  expect((await post("/api/auth/passkey/login/verify", { challengeId, response })).statusCode).toBe(200);
  const again = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(again.statusCode).toBe(401);
  expect(again.json().code).toBe("passkeys.rejected");
});

test("Anmeldung scheitert bei fremder Herausforderung, falschem Origin und unbekanntem Passkey", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);

  // Antwort auf eine andere Herausforderung als die ausgegebene.
  const a = await loginOptions();
  const wrongChallenge = await post("/api/auth/passkey/login/verify", {
    challengeId: a.challengeId,
    response: auth.get(b64(randomBytes(32))),
  });
  expect(wrongChallenge.statusCode).toBe(401);
  expect(wrongChallenge.json().code).toBe("passkeys.rejected");

  // Antwort, die für eine andere Domain erzeugt wurde.
  const b = await loginOptions();
  const wrongOrigin = await post("/api/auth/passkey/login/verify", {
    challengeId: b.challengeId,
    response: auth.get(b.options.challenge, { origin: "https://evil.example" }),
  });
  expect(wrongOrigin.statusCode).toBe(401);

  // Unbekannte Herausforderung und unbekannter Passkey.
  const unknownChallenge = await post("/api/auth/passkey/login/verify", {
    challengeId: "gibt-es-nicht",
    response: auth.get(b.options.challenge),
  });
  expect(unknownChallenge.statusCode).toBe(401);
  const c = await loginOptions();
  const stranger = new SoftAuthenticator();
  const unknownKey = await post("/api/auth/passkey/login/verify", {
    challengeId: c.challengeId,
    response: stranger.get(c.options.challenge),
  });
  expect(unknownKey.statusCode).toBe(401);
});

test("Eine Antwort mit gefälschter Signatur wird abgelehnt", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const { challengeId, options } = await loginOptions();
  const response = auth.get(options.challenge);
  const sig = Buffer.from(response.response.signature, "base64url");
  sig[sig.length - 1] = sig[sig.length - 1]! ^ 0xff;
  response.response.signature = sig.toString("base64url");
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response });
  expect(res.statusCode).toBe(401);
});

test("Ein zurückgesetzter Zähler (Klon-Verdacht) wird abgelehnt", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const first = await loginOptions();
  expect(
    (await post("/api/auth/passkey/login/verify", {
      challengeId: first.challengeId,
      response: auth.get(first.options.challenge, { counter: 5 }),
    })).statusCode,
  ).toBe(200);
  const second = await loginOptions();
  const replay = await post("/api/auth/passkey/login/verify", {
    challengeId: second.challengeId,
    response: auth.get(second.options.challenge, { counter: 3 }),
  });
  expect(replay.statusCode).toBe(401);
});

test("Gelöschter Passkey meldet nicht mehr an, unbekannte ID gibt 404", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const del = await app.inject({
    method: "DELETE",
    url: `/api/auth/passkeys/${auth.id}`,
    headers: { ...HEADERS, cookie },
  });
  expect(del.statusCode).toBe(200);
  const { challengeId, options } = await loginOptions();
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(res.statusCode).toBe(401);
  const again = await app.inject({
    method: "DELETE",
    url: `/api/auth/passkeys/${auth.id}`,
    headers: { ...HEADERS, cookie },
  });
  expect(again.statusCode).toBe(404);
  expect(again.json().code).toBe("common.notFound");
});

test("Passkey-Endpunkte prüfen den Origin", async () => {
  const res = await post("/api/auth/passkey/login/options", {}, undefined, {
    host: "tmux.test",
    origin: "https://evil.example",
  });
  expect(res.statusCode).toBe(403);
});

test("Nach 5 Fehlversuchen sperrt die Passkey-Anmeldung", async () => {
  const fremd = new SoftAuthenticator();
  const versuch = async () => {
    const { challengeId, options } = await loginOptions();
    return post("/api/auth/passkey/login/verify", { challengeId, response: fremd.get(options.challenge) });
  };
  for (let i = 0; i < 5; i++) expect((await versuch()).statusCode).toBe(401);
  const { challengeId, options } = await loginOptions();
  const blocked = await post("/api/auth/passkey/login/verify", { challengeId, response: fremd.get(options.challenge) });
  expect(blocked.statusCode).toBe(429);
  expect(blocked.json().code).toBe("common.tooManyAttempts");
});

test("Eine fehlende Herausforderung zählt nicht in die Sperre (sonst ließe sich die Anmeldung der Person aussperren)", async () => {
  const auth = await registerPasskey(await passwordCookie());
  for (let i = 0; i < 10; i++) {
    const res = await post("/api/auth/passkey/login/verify", { challengeId: `weg${i}`, response: { id: "y" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("passkeys.rejected");
  }
  const { challengeId, options } = await loginOptions();
  const ok = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(ok.statusCode).toBe(200);
});

// --- Anmeldung nur per Passkey ---

async function passkeyCookie(auth: SoftAuthenticator): Promise<string> {
  const { challengeId, options } = await loginOptions();
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(res.statusCode).toBe(200);
  return `sid=${res.cookies.find((c) => c.name === "sid")!.value}`;
}

async function reauthPasskey(cookie: string, auth: SoftAuthenticator) {
  const o = await post("/api/auth/reauth/passkey/options", {}, cookie);
  expect(o.statusCode).toBe(200);
  const { challengeId, options } = o.json();
  return post("/api/auth/reauth/passkey/verify", { challengeId, response: auth.get(options.challenge) }, cookie);
}

test("Anmeldeart: Voreinstellung Passwort, Umstellen auf Passkey nur mit vorhandenem Passkey", async () => {
  expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toEqual({ passwordLogin: true, setupRequired: false });
  expect(getLoginMode(db)).toBe("password");

  const r = switchLoginMode(db, "passkey");
  expect(r.ok).toBe(false);
  expect(getLoginMode(db)).toBe("password");

  const cookie = await passwordCookie();
  await registerPasskey(cookie);
  const ok = switchLoginMode(db, "passkey");
  expect(ok).toEqual({ ok: true, endedSessions: 1 });
  // Die alte Passwort-Sitzung ist beendet.
  expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(401);
  expect(switchLoginMode(db, "password")).toEqual({ ok: true, endedSessions: 0 });
  expect(getLoginMode(db)).toBe("password");
});

test("Modus passkey: Passwort-Wege sind abgeschaltet, die Passkey-Anmeldung geht weiter", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  switchLoginMode(db, "passkey");

  expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toEqual({ passwordLogin: false, setupRequired: false });
  const login = await post("/api/auth/login", { username: "alice", password: PASSWORD });
  expect(login.statusCode).toBe(404);
  expect(login.json().code).toBe("common.notFound");
  expect(login.cookies.length).toBe(0);

  const pk = await passkeyCookie(auth);
  const pw = await post("/api/auth/password", { current: PASSWORD, next: "ein-ganz-neues-passwort" }, pk);
  expect(pw.statusCode).toBe(404);
  expect(pw.json().code).toBe("common.notFound");
  const re = await post("/api/auth/reauth", { password: PASSWORD }, pk);
  expect(re.statusCode).toBe(404);
  expect(re.json().code).toBe("common.notFound");

  // Zurück auf „password“ (Fallback auf dem Pi): die Passwort-Anmeldung geht sofort wieder, ohne Neustart.
  switchLoginMode(db, "password");
  expect((await post("/api/auth/login", { username: "alice", password: PASSWORD })).statusCode).toBe(200);
});

test("Modus passkey: Passkeys verwalten verlangt eine Passkey-Bestätigung, der letzte Passkey bleibt", async () => {
  const first = await registerPasskey(await passwordCookie(), "Erstes");
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(first);

  // Ohne Bestätigung: gesperrt.
  expect((await post("/api/auth/passkey/register/options", {}, cookie)).statusCode).toBe(403);
  const delNoReauth = await app.inject({ method: "DELETE", url: `/api/auth/passkeys/${first.id}`, headers: { ...HEADERS, cookie } });
  expect(delNoReauth.statusCode).toBe(403);
  expect(delNoReauth.json().code).toBe("common.reauth");

  // Mit Bestätigung: ein zweiter Passkey lässt sich anlegen.
  expect((await reauthPasskey(cookie, first)).statusCode).toBe(200);
  const second = await registerPasskey(cookie, "Zweites");

  // Den letzten Passkey kann man nicht entfernen, den vorletzten schon.
  const del = (id: string) => app.inject({ method: "DELETE", url: `/api/auth/passkeys/${id}`, headers: { ...HEADERS, cookie } });
  expect((await del(first.id)).statusCode).toBe(200);
  const last = await del(second.id);
  expect(last.statusCode).toBe(409);
  expect(last.json().code).toBe("passkeys.lastPasskey");
});

test("Passkey-Bestätigung: falscher oder fremder Passkey, Herausforderung nur einmal, Sperre", async () => {
  const cookie = await passwordCookie();
  await registerPasskey(cookie);
  const stranger = new SoftAuthenticator();

  const o = await post("/api/auth/reauth/passkey/options", {}, cookie);
  const { challengeId, options } = o.json();
  const bad = await post("/api/auth/reauth/passkey/verify", { challengeId, response: stranger.get(options.challenge) }, cookie);
  expect(bad.statusCode).toBe(401);
  expect(bad.json().code).toBe("passkeys.rejected");
  // Dieselbe Herausforderung ist verbraucht.
  const again = await post("/api/auth/reauth/passkey/verify", { challengeId, response: stranger.get(options.challenge) }, cookie);
  expect(again.statusCode).toBe(401);

  // Ohne Sitzung gibt es das nicht.
  expect((await post("/api/auth/reauth/passkey/options", {})).statusCode).toBe(401);

  // Nach 5 Fehlversuchen: 429.
  for (let i = 0; i < 4; i++) {
    const oo = (await post("/api/auth/reauth/passkey/options", {}, cookie)).json();
    await post("/api/auth/reauth/passkey/verify", { challengeId: oo.challengeId, response: stranger.get(oo.options.challenge) }, cookie);
  }
  const oo = (await post("/api/auth/reauth/passkey/options", {}, cookie)).json();
  const locked = await post("/api/auth/reauth/passkey/verify", { challengeId: oo.challengeId, response: stranger.get(oo.options.challenge) }, cookie);
  expect(locked.statusCode).toBe(429);
  expect(locked.json().code).toBe("common.tooManyAttempts");
});

test("Passkey-Bestätigung ohne registrierten Passkey: 409 passkeys.none", async () => {
  const cookie = await passwordCookie();
  const res = await post("/api/auth/reauth/passkey/options", {}, cookie);
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("passkeys.none");
});

test("Höchstens 20 Passkeys je Person: 409 passkeys.tooMany", async () => {
  const cookie = await passwordCookie();
  for (let i = 0; i < 20; i++) await registerPasskey(cookie, `Gerät ${i}`);
  const res = await post("/api/auth/passkey/register/options", {}, cookie);
  expect(res.statusCode).toBe(409);
  expect(res.json().code).toBe("passkeys.tooMany");
});

test("Unbekannte Herausforderung beim Registrieren: 400 passkeys.challengeExpired", async () => {
  const cookie = await passwordCookie();
  const res = await post("/api/auth/passkey/register/verify", { challengeId: "x", response: {} }, cookie);
  expect(res.statusCode).toBe(400);
  expect(res.json().code).toBe("passkeys.challengeExpired");
});

test("Zu viele offene Herausforderungen angemeldeter Personen: 429 passkeys.tooManyRequests", async () => {
  const cookie = await passwordCookie();
  for (let i = 0; i < 200; i++) expect((await post("/api/auth/passkey/register/options", {}, cookie)).statusCode).toBe(200);
  const res = await post("/api/auth/passkey/register/options", {}, cookie);
  expect(res.statusCode).toBe(429);
  expect(res.json().code).toBe("passkeys.tooManyRequests");
});

test("Passkey-Bestätigung öffnet die Host-Shell (Modus passkey)", async () => {
  const auth = await registerPasskey(await passwordCookie());
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(auth);

  const closes: number[] = [];
  const open = () =>
    app.injectWS("/api/hosts/pi/shell", { headers: { ...HEADERS, cookie } }, { onInit: (w) => w.on("close", (c) => closes.push(c)) });
  await open();
  await new Promise((r) => setTimeout(r, 100));
  expect(closes).toEqual([4401]);

  expect((await reauthPasskey(cookie, auth)).statusCode).toBe(200);
  const ws = await open();
  await new Promise((r) => setTimeout(r, 100));
  expect(closes).toEqual([4401]); // nicht erneut geschlossen
  ws.terminate();
});

// --- Anmeldenamen ändern ---

const patchMe = (cookie: string, username: string) =>
  app.inject({ method: "PATCH", url: "/api/auth/me", headers: { ...HEADERS, cookie }, payload: { username } });

const VON = (ip: string) => ({ ...HEADERS, "x-forwarded-for": ip });

test("Anmelde-Herausforderungen sind je Adresse begrenzt: die 21. derselben Adresse verdrängt nur die älteste dieser Adresse", async () => {
  const first = (await post("/api/auth/passkey/login/options", {})).json().challengeId as string;
  for (let i = 0; i < 20; i++) expect((await post("/api/auth/passkey/login/options", {})).statusCode).toBe(200);
  expect((await post("/api/auth/passkey/login/verify", { challengeId: first, response: {} })).statusCode).toBe(401);
  expect((await post("/api/auth/passkey/login/options", {})).statusCode).toBe(200);
});

test("Eine andere Adresse kann die Herausforderung der Person nicht verdrängen", async () => {
  const auth = await registerPasskey(await passwordCookie());
  const { challengeId, options } = await loginOptions(); // Adresse der Person
  // 300 Anfragen aus 10 fremden Adressen (je 30, das ist das Limit je Minute; jede Adresse verdrängt nur ihre eigenen).
  for (let i = 0; i < 300; i++) expect((await post("/api/auth/passkey/login/options", {}, undefined, VON(`203.0.113.${(i % 10) + 1}`))).statusCode).toBe(200);
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(res.statusCode).toBe(200);
});

test("Anmelde-Optionen: 30 Anfragen je Adresse und Minute, die 31. gibt 429, andere Adressen nicht, nach einer Minute wieder frei", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const db2 = openDb(":memory:");
    await upsertUser(db2, "bob", PASSWORD);
    const app2 = await buildApp({ db: db2, sessions: { tmux: new FakeTmux(), projectsDir: tempProjectsDir(), claudeBin: "/opt/claude", claudeConfigFile: tempClaudeConfig() } });
    await app2.ready();
    const options = (ip: string) => app2.inject({ method: "POST", url: "/api/auth/passkey/login/options", headers: VON(ip), payload: {} });
    for (let i = 0; i < 30; i++) expect((await options("203.0.113.7")).statusCode, `Anfrage ${i}`).toBe(200);
    const gesperrt = await options("203.0.113.7");
    expect(gesperrt.statusCode).toBe(429);
    expect(gesperrt.json().code).toBe("common.tooManyAttempts");
    expect((await options("203.0.113.8")).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await options("203.0.113.7")).statusCode).toBe(200);
    await app2.close();
  } finally {
    vi.useRealTimers();
  }
});

test("Gesamtgrenze der Anmelde-Herausforderungen: voll verdrängt die Adresse mit den meisten, die Person bleibt unberührt", async () => {
  const cookie = await passwordCookie();
  const auth = await registerPasskey(cookie);
  const { challengeId, options } = await loginOptions(); // die Person, eine offene Herausforderung
  for (let ip = 0; ip < 100; ip++) {
    for (let i = 0; i < 20; i++) await post("/api/auth/passkey/login/options", {}, undefined, VON(`198.51.100.${ip + 1}`));
  }
  // Jetzt ist die Gesamtgrenze erreicht; weitere Anfragen gehen weiter, die der Person bleibt gültig.
  expect((await post("/api/auth/passkey/login/options", {}, undefined, VON("192.0.2.77"))).statusCode).toBe(200);
  expect((await post("/api/auth/passkey/register/options", {}, cookie)).statusCode).toBe(200);
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response: auth.get(options.challenge) });
  expect(res.statusCode).toBe(200);
}, 60_000);

test("Anmeldename ändern: ohne Bestätigung 403, ohne Sitzung 401, mit Bestätigung geht es, auch alice → Alice", async () => {
  const first = await registerPasskey(await passwordCookie(), "Erstes");
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(first);

  const ohne = await patchMe(cookie, "Alice");
  expect(ohne.statusCode).toBe(403);
  expect(ohne.json()).toEqual({ error: "Please confirm again.", code: "common.reauth" });
  expect((await app.inject({ method: "PATCH", url: "/api/auth/me", headers: HEADERS, payload: { username: "Alice" } })).statusCode).toBe(401);

  expect((await reauthPasskey(cookie, first)).statusCode).toBe(200);
  // Nur die Schreibweise: die Spalte ist ohne Beachtung der Groß-/Kleinschreibung eindeutig, die eigene Zeile zählt nicht.
  const same = await patchMe(cookie, "Alice");
  expect(same.statusCode).toBe(200);
  expect(same.json()).toEqual({ username: "Alice" });
  expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json()).toEqual({ username: "Alice" });
  expect(db.prepare("SELECT username FROM users").all()).toEqual([{ username: "Alice" }]);
});

test("Anmeldename ändern: Leerzeichen und Umlaute zwischen den Teilen gehen, sonst 400", async () => {
  const first = await registerPasskey(await passwordCookie(), "Erstes");
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(first);
  expect((await reauthPasskey(cookie, first)).statusCode).toBe(200);
  for (const bad of ["Alice  Müller", "a/b", "Alice<Müller>"]) {
    const res = await patchMe(cookie, bad);
    expect(res.statusCode, bad).toBe(400);
    expect(res.json().code, bad).toBe("auth.usernameRule");
  }
  // Zu lang: schon das Schema lehnt ab.
  const lang = await patchMe(cookie, "x".repeat(65));
  expect(lang.statusCode).toBe(400);
  expect(lang.json().code).toBe("common.badRequest");
  const ok = await patchMe(cookie, "Alice Müller");
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toEqual({ username: "Alice Müller" });
});

test("Anmeldename ändern: nach der Umbenennung geht die Passkey-Anmeldung weiter, Passkeys und Sitzung bleiben", async () => {
  const first = await registerPasskey(await passwordCookie(), "Erstes");
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(first);
  expect((await reauthPasskey(cookie, first)).statusCode).toBe(200);
  expect((await patchMe(cookie, "chef.1")).statusCode).toBe(200);

  // Die aktuelle Sitzung bleibt gültig, der Passkey meldet mit dem neuen Namen an.
  expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);
  const { challengeId, options } = await loginOptions();
  const res = await post("/api/auth/passkey/login/verify", { challengeId, response: first.get(options.challenge) });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ username: "chef.1" });
  expect((await app.inject({ method: "GET", url: "/api/auth/passkeys", headers: { cookie } })).json()).toHaveLength(1);
});

test("Anmeldename ändern: ungültige Namen und Namen anderer Benutzer werden abgelehnt", async () => {
  await upsertUser(db, "anna", PASSWORD);
  const first = await registerPasskey(await passwordCookie(), "Erstes");
  switchLoginMode(db, "passkey");
  const cookie = await passkeyCookie(first);
  expect((await reauthPasskey(cookie, first)).statusCode).toBe(200);

  for (const bad of ["", "   ", "a  b", "a\tb", "a\nb", "x".repeat(65), "a/b", "<b>"]) {
    expect([400].includes((await patchMe(cookie, bad)).statusCode), JSON.stringify(bad)).toBe(true);
  }
  const belegt = await patchMe(cookie, "ANNA");
  expect(belegt.statusCode).toBe(409);
  expect(belegt.json().code).toBe("auth.usernameTaken");
  expect(db.prepare("SELECT username FROM users ORDER BY id").all()).toEqual([{ username: "alice" }, { username: "anna" }]);
});

test("Anmeldename ändern: im Modus Passwort gilt die Passwort-Bestätigung, danach geht auch der Login mit dem neuen Namen", async () => {
  const cookie = await passwordCookie();
  expect((await patchMe(cookie, "Alice")).statusCode).toBe(403);
  expect((await post("/api/auth/reauth", { password: PASSWORD }, cookie)).statusCode).toBe(200);
  expect((await patchMe(cookie, "chef")).statusCode).toBe(200);
  expect((await post("/api/auth/login", { username: "chef", password: PASSWORD })).statusCode).toBe(200);
  expect((await post("/api/auth/login", { username: "alice", password: PASSWORD })).statusCode).toBe(401);
});
