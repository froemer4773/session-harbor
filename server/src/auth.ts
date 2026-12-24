import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { addressKey } from "./address.js";
import fastifyCookie from "@fastify/cookie";
import type { DatabaseSync } from "node:sqlite";
import { Limiter, LimiterFull } from "./limiter.js";
import { createLockout } from "./lockout.js";
import { DUMMY_HASH, hashPassword, verifyPassword } from "./password.js";
import { MIN_PASSWORD_LENGTH, USERNAME_RE, USERNAME_RULE_EN } from "./users.js";
import { registerSetup } from "./setup.js";
import { registerPasskeys } from "./passkeys.js";
import { getLoginMode } from "./loginMode.js";
import { sendError } from "./errors.js";

declare module "fastify" {
  interface FastifyInstance {
    // Ob die Sitzung dieser Anfrage (Cookie) noch gültig ist: für offene Terminals, die nach Abmelden, Passwortwechsel
    // oder `login-mode passkey` nicht weiterlaufen dürfen.
    sessionValid(req: FastifyRequest): boolean;
  }
  interface FastifyRequest {
    user?: { id: number; username: string };
    // Wahr, wenn die Person sich in den letzten REAUTH_MS erneut bestätigt hat (Passwort bzw. im Modus „passkey“
    // per Passkey; für die Host-Shell und das Verwalten von Passkeys).
    reauthed?: boolean;
  }
}

const COOKIE = "sid";

// Sitzungs-Cookie nur über HTTPS (Secure), im Produktivbetrieb. Ausnahme: INSECURE_HTTP=1 für den reinen Heimnetzbetrieb
// ohne HTTPS, den der Betreiber bei der Einrichtung bewusst gewählt hat. Nur genau „1“ schaltet es ab.
export const insecureHttp = () => process.env.INSECURE_HTTP === "1";
const secureCookie = () => process.env.NODE_ENV === "production" && !insecureHttp();
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
// Leerlauf: Eine Sitzung ohne Anfrage verfällt nach 7 Tagen (zusätzlich zur festen Grenze von 14 Tagen). Die letzte
// Nutzung wird höchstens alle 5 Minuten geschrieben, damit nicht jede Anfrage die Datenbank beschreibt.
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
// Je Benutzername unabhängig von der Adresse (falls jemand die Adresse fälschen kann oder viele Adressen nutzt).
const MAX_FAILURES_PER_USER = 20;
// Je Adresse unabhängig vom Namen: wer bei jedem Versuch einen neuen Namen nimmt, läuft sonst nie in eine Sperre,
// und jeder Versuch kostet einen vollen scrypt-Lauf.
const MAX_ATTEMPTS_PER_IP = 30;
// Gleichzeitige Passwortprüfungen auf dem öffentlichen Anmeldeweg (scrypt belegt Threads des gemeinsamen Pools).
const LOGIN_CONCURRENT = 2;
const LOGIN_QUEUE = 6;
export const REAUTH_MS = 5 * 60 * 1000;

// Ohne Anmeldung erreichbar. Alles andere unter /api/ verlangt eine Sitzung.
const PUBLIC_PATHS = new Set([
  "/api/health",
  "/api/auth/login",
  "/api/auth/config",
  "/api/auth/setup",
  "/api/auth/passkey/login/options",
  "/api/auth/passkey/login/verify",
]);

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Origin muss zum Host passen (oder zu ALLOWED_ORIGIN, falls gesetzt).
function originOk(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  const allowed = process.env.ALLOWED_ORIGIN;
  if (allowed) return origin === allowed;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function registerAuth(app: FastifyInstance, db: DatabaseSync, opts: { setupCodeFile?: string } = {}): Promise<void> {
  await app.register(fastifyCookie);

  // Schemafehler von Fastify (zu langer Name, fehlendes Feld …) bekommen denselben Code wie alle anderen
  // 400er; alles andere läuft unverändert durch die Standardbehandlung von Fastify.
  app.setErrorHandler((err, _req, reply) => {
    if ((err as { validation?: unknown }).validation) return sendError(reply, 400, "common.badRequest", "Invalid request.");
    return reply.send(err);
  });

  // Erneute Passwort-Bestätigung je Sitzung (nur im Speicher, ein Neustart der App verlangt sie neu).
  const reauth = new Map<string, number>();

  // Prüft die Sitzung (feste Grenze und Leerlauf) und schreibt die letzte Nutzung fort. Eine offene Terminal-Verbindung
  // fragt über sessionValid regelmäßig nach und hält die Sitzung damit am Leben.
  function touchSession(tokenHash: string): { id: number; username: string } | undefined {
    const now = Date.now();
    const row = db
      .prepare(
        `SELECT u.id AS id, u.username AS username, COALESCE(s.last_seen, s.created_at) AS seen FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND COALESCE(s.last_seen, s.created_at) > ?`,
      )
      .get(tokenHash, now, now - IDLE_MS) as { id: number; username: string; seen: number } | undefined;
    if (!row) return undefined;
    if (now - row.seen > TOUCH_MS) db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(now, tokenHash);
    return { id: row.id, username: row.username };
  }

  app.decorate("sessionValid", (req: FastifyRequest): boolean => {
    const token = req.cookies?.[COOKIE];
    if (!token) return false;
    return !!touchSession(sha256(token));
  });

  // Sperre nach zu vielen Fehlversuchen (gilt für Passwort und Passkey).
  const lockout = createLockout();
  const loginLimiter = new Limiter(LOGIN_CONCURRENT, LOGIN_QUEUE);

  // Merkt die erneute Bestätigung der Sitzung für REAUTH_MS.
  function markReauthed(req: FastifyRequest): void {
    const now = Date.now();
    for (const [k, until] of reauth) if (until <= now) reauth.delete(k);
    reauth.set(sha256(req.cookies[COOKIE]!), now + REAUTH_MS);
  }

  const passkeyOnly = () => getLoginMode(db) === "passkey";

  // Legt eine Login-Sitzung an und setzt das Cookie.
  function startSession(reply: FastifyReply, userId: number): void {
    const now = Date.now();
    db.prepare("DELETE FROM sessions WHERE expires_at <= ? OR COALESCE(last_seen, created_at) <= ?").run(now, now - IDLE_MS);
    const token = randomBytes(32).toString("base64url");
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).run(sha256(token), userId, now, now + SESSION_MS, now);
    reply.setCookie(COOKIE, token, {
      httpOnly: true,
      secure: secureCookie(),
      sameSite: "strict",
      path: "/",
      maxAge: SESSION_MS / 1000,
    });
  }

  app.addHook("onRequest", async (req, reply) => {
    // Der Router entschlüsselt Prozentzeichen („/%61pi/…“ trifft „/api/…“), also muss die Prüfung auf dem
    // entschlüsselten Pfad und zusätzlich auf der gefundenen Route beruhen, nicht auf dem rohen Text.
    let url = req.url.split("?")[0]!;
    try {
      url = decodeURIComponent(url);
    } catch {
      return sendError(reply, 400, "common.badRequest", "Invalid request.");
    }
    if (!url.startsWith("/api/") && !(req.routeOptions?.url ?? "").startsWith("/api/")) return;

    // Zustandsändernde Anfragen und WebSocket-Aufbau: Origin prüfen.
    const isUpgrade = req.headers.upgrade?.toLowerCase() === "websocket";
    if ((req.method !== "GET" && req.method !== "HEAD") || isUpgrade) {
      if (!originOk(req)) return sendError(reply, 403, "common.origin", "Request origin not allowed.");
    }

    if (PUBLIC_PATHS.has(url)) return;

    const token = req.cookies[COOKIE];
    if (token) {
      const row = touchSession(sha256(token));
      if (row) {
        req.user = row;
        req.reauthed = (reauth.get(sha256(token)) ?? 0) > Date.now();
        return;
      }
    }
    return sendError(reply, 401, "common.unauthorized", "Not signed in.");
  });

  app.post(
    "/api/auth/login",
    {
      schema: {
        body: {
          type: "object",
          required: ["username", "password"],
          additionalProperties: false,
          properties: {
            username: { type: "string", minLength: 1, maxLength: 64 },
            password: { type: "string", minLength: 1, maxLength: 256 },
          },
        },
      },
    },
    async (req, reply) => {
      // Im Modus „passkey“ gibt es diesen Weg nicht (kein Brute-Force-Ziel).
      if (passkeyOnly()) return sendError(reply, 404, "common.notFound", "Not found.");
      const { username, password } = req.body as { username: string; password: string };
      const key = `${addressKey(req.ip)}|${username.toLowerCase()}`;
      const userKey = `user|${username.toLowerCase()}`;
      const ipKey = `${addressKey(req.ip)}|*`;
      if (lockout.isLocked(key) || lockout.isLocked(userKey, MAX_FAILURES_PER_USER) || lockout.isLocked(ipKey, MAX_ATTEMPTS_PER_IP)) {
        return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
      }
      // Ist die Prüfung ausgelastet, wird abgewiesen, ohne den Versuch zu zählen: nichts wurde geprüft, und fremde Fluten
      // sollen die Sperre eines Namens oder einer Adresse nicht füllen. (Kein await zwischen dieser Prüfung und run.)
      if (loginLimiter.full()) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
      // Den Versuch sofort vormerken (vor dem langsamen Prüfen), sonst könnten viele gleichzeitige Anfragen die Sperre
      // unterlaufen. Bei Erfolg wird die Vormerkung wieder gelöscht.
      lockout.recordFailure(key);
      lockout.recordFailure(userKey);
      lockout.recordFailure(ipKey); // wird bei Erfolg bewusst nicht gelöscht, nur verfallen lassen

      const user = db
        .prepare("SELECT id, username, password_hash FROM users WHERE username = ?")
        .get(username) as { id: number; username: string; password_hash: string } | undefined;
      let ok: boolean;
      try {
        ok = await loginLimiter.run(() => verifyPassword(password, user?.password_hash ?? DUMMY_HASH));
      } catch (err) {
        if (err instanceof LimiterFull) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
        throw err;
      }

      if (!user || !ok) {
        return sendError(reply, 401, "auth.badCredentials", "Wrong username or password.");
      }

      lockout.clear(key);
      lockout.clear(userKey);
      startSession(reply, user.id);
      return { username: user.username };
    },
  );

  app.post("/api/auth/logout", async (req, reply) => {
    const token = req.cookies[COOKIE];
    if (token) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
      reauth.delete(sha256(token));
    }
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  // Passwort ändern: verlangt das aktuelle Passwort, gleiche Sperre wie bei der Anmeldung.
  // Alle anderen Sitzungen dieses Benutzers werden beendet, die aktuelle bleibt.
  app.post(
    "/api/auth/password",
    {
      schema: {
        body: {
          type: "object",
          required: ["current", "next"],
          additionalProperties: false,
          properties: {
            current: { type: "string", minLength: 1, maxLength: 256 },
            next: { type: "string", minLength: MIN_PASSWORD_LENGTH, maxLength: 256 },
          },
        },
      },
    },
    async (req, reply) => {
      if (passkeyOnly()) return sendError(reply, 404, "common.notFound", "Not found.");
      const { current, next } = req.body as { current: string; next: string };
      const user = req.user!;
      const key = `${addressKey(req.ip)}|${user.username.toLowerCase()}`;
      if (lockout.isLocked(key)) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");

      const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(user.id) as
        | { password_hash: string }
        | undefined;
      if (!row || !(await verifyPassword(current, row.password_hash))) {
        lockout.recordFailure(key);
        return sendError(reply, 401, "auth.currentPasswordWrong", "The current password is wrong.");
      }
      if (next === current) {
        return sendError(reply, 400, "auth.passwordUnchanged", "The new password must differ from the current one.");
      }

      lockout.clear(key);
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(next), user.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").run(
        user.id,
        sha256(req.cookies[COOKIE]!),
      );
      return { ok: true };
    },
  );

  // Passwort erneut bestätigen, bevor eine Host-Shell geöffnet werden darf. Gleiche Sperre wie bei der Anmeldung.
  app.post(
    "/api/auth/reauth",
    {
      schema: {
        body: {
          type: "object",
          required: ["password"],
          additionalProperties: false,
          properties: { password: { type: "string", minLength: 1, maxLength: 256 } },
        },
      },
    },
    async (req, reply) => {
      if (passkeyOnly()) return sendError(reply, 404, "common.notFound", "Not found.");
      const { password } = req.body as { password: string };
      const user = req.user!;
      const key = `${addressKey(req.ip)}|${user.username.toLowerCase()}`;
      if (lockout.isLocked(key)) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
      const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(user.id) as
        | { password_hash: string }
        | undefined;
      if (!row || !(await verifyPassword(password, row.password_hash))) {
        lockout.recordFailure(key);
        return sendError(reply, 401, "auth.passwordWrong", "The password is wrong.");
      }
      lockout.clear(key);
      markReauthed(req);
      return { ok: true, validSeconds: REAUTH_MS / 1000 };
    },
  );

  // Ohne Anmeldung: sagt der Anmeldeseite, ob es ein Passwortfeld gibt. Kein Geheimnis, nur der Modus.
  // setupRequired: Es gibt noch keinen Benutzer, die Anmeldeseite zeigt dann die Ersteinrichtung.
  app.get("/api/auth/config", async () => ({
    passwordLogin: !passkeyOnly(),
    setupRequired: (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c === 0,
  }));

  app.get("/api/auth/me", async (req) => ({ username: req.user!.username }));

  // Anmeldenamen ändern (nur der eigene). Verlangt eine Bestätigung in den letzten 5 Minuten, in beiden Modi.
  // Passkeys und Passwort hängen an der Benutzer-ID und bleiben gültig, Sitzungen ebenfalls.
  app.patch(
    "/api/auth/me",
    {
      schema: {
        body: {
          type: "object",
          required: ["username"],
          additionalProperties: false,
          properties: { username: { type: "string", minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (req, reply) => {
      if (!req.reauthed) return sendError(reply, 403, "common.reauth", "Please confirm again.");
      const username = (req.body as { username: string }).username.trim();
      if (!USERNAME_RE.test(username)) return sendError(reply, 400, "auth.usernameRule", USERNAME_RULE_EN);
      const user = req.user!;
      try {
        // Die Spalte ist NOCASE-eindeutig; ein Wechsel nur der Schreibweise (alice → Alice) betrifft nur die eigene Zeile.
        db.prepare("UPDATE users SET username = ? WHERE id = ?").run(username, user.id);
      } catch (err) {
        if (String((err as Error).message).includes("UNIQUE")) return sendError(reply, 409, "auth.usernameTaken", "This name is already taken.");
        throw err;
      }
      req.log.info({ userId: user.id, from: user.username, to: username }, "Anmeldename geändert");
      return { username };
    },
  );

  await registerPasskeys(app, db, { startSession, lockout, optionsLimit: createLockout(Date.now, 60_000, 30), markReauthed, passkeyOnly });
  await registerSetup(app, db, { startSession, lockout, codeFile: opts.setupCodeFile });
}
