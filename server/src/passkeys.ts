import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { sendError } from "./errors.js";

const RP_NAME = "SessionHarbor";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 200;
const MAX_PASSKEYS = 20;

export interface PasskeyDeps {
  startSession(reply: FastifyReply, userId: number): void;
  /** Merkt die erneute Bestätigung der Sitzung (5 Minuten). */
  markReauthed(req: FastifyRequest): void;
  /** Wahr, wenn die Passwort-Wege abgeschaltet sind (Modus „passkey“). */
  passkeyOnly(): boolean;
  lockout: {
    isLocked(key: string): boolean;
    recordFailure(key: string): void;
    clear(key: string): void;
  };
}

type Challenge = { challenge: string; kind: "login" | "register" | "reauth"; userId?: number; expires: number };

interface PasskeyRow {
  id: string;
  user_id: number;
  public_key: ReturnType<Uint8Array["slice"]>;
  counter: number;
  transports: string | null;
}

function parseTransports(json: string | null): string[] | undefined {
  if (!json) return undefined;
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? (v.filter((t): t is string => typeof t === "string")) : undefined;
  } catch {
    return undefined;
  }
}

// Origin und RP-ID kommen aus dem Origin-Header. Der Auth-Hook hat ihn bei jeder POST-Anfrage
// bereits gegen Host bzw. ALLOWED_ORIGIN geprüft. Der Browser bindet den Passkey ohnehin an
// die echte Domain, eine gefälschte Domain kann also keine gültige Antwort erzeugen.
function originInfo(req: FastifyRequest): { origin: string; rpID: string } {
  const origin = req.headers.origin!;
  return { origin, rpID: new URL(origin).hostname };
}

export async function registerPasskeys(
  app: FastifyInstance,
  db: DatabaseSync,
  deps: PasskeyDeps,
): Promise<void> {
  // Offene Herausforderungen, nur im Speicher, einmal verwendbar.
  const challenges = new Map<string, Challenge>();

  function purge(): void {
    const now = Date.now();
    for (const [id, c] of challenges) if (c.expires <= now) challenges.delete(id);
  }

  function put(c: Omit<Challenge, "expires">): string | null {
    purge();
    // Anmelde-Herausforderungen kann jeder ohne Sitzung anfordern: Ist ihr Platz voll, wird die älteste verdrängt,
    // sonst könnte ein Angreifer den Passkey-Login für alle blockieren. Die Herausforderungen angemeldeter Personen
    // (Anlegen, Bestätigen) zählen getrennt und werden nie von Anmeldungen verdrängt.
    const same = [...challenges].filter(([, x]) => (x.kind === "login") === (c.kind === "login"));
    if (same.length >= MAX_CHALLENGES) {
      if (c.kind !== "login") return null;
      challenges.delete(same[0]![0]);
    }
    const id = randomBytes(16).toString("base64url");
    challenges.set(id, { ...c, expires: Date.now() + CHALLENGE_TTL_MS });
    return id;
  }

  // Entnimmt die Herausforderung (ungültig nach dem ersten Versuch, auch bei Fehlern).
  function take(id: string, kind: Challenge["kind"], userId?: number): Challenge | null {
    const c = challenges.get(id);
    challenges.delete(id);
    if (!c || c.expires <= Date.now() || c.kind !== kind) return null;
    if ((kind === "register" || kind === "reauth") && c.userId !== userId) return null;
    return c;
  }

  const responseSchema = { type: "object" } as const;

  // --- Anmelden (ohne Sitzung) ---

  app.post("/api/auth/passkey/login/options", async (req, reply) => {
    const { rpID } = originInfo(req);
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: "required",
      timeout: 60_000,
    });
    const challengeId = put({ challenge: options.challenge, kind: "login" });
    if (!challengeId) return sendError(reply, 429, "passkeys.tooManyRequests", "Too many requests.");
    return { challengeId, options };
  });

  app.post(
    "/api/auth/passkey/login/verify",
    {
      schema: {
        body: {
          type: "object",
          required: ["challengeId", "response"],
          additionalProperties: false,
          properties: {
            challengeId: { type: "string", minLength: 1, maxLength: 64 },
            response: responseSchema,
          },
        },
      },
    },
    async (req, reply) => {
      const { challengeId, response } = req.body as {
        challengeId: string;
        response: AuthenticationResponseJSON;
      };
      const key = `${req.ip}|passkey`;
      if (deps.lockout.isLocked(key)) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");

      const fail = () => {
        deps.lockout.recordFailure(key);
        return sendError(reply, 401, "passkeys.rejected", "Passkey not accepted.");
      };

      const ch = take(challengeId, "login");
      if (!ch || typeof response.id !== "string") return fail();

      const row = db
        .prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ?")
        .get(response.id) as PasskeyRow | undefined;
      if (!row) return fail();

      const { origin, rpID } = originInfo(req);
      let verified = false;
      let newCounter = row.counter;
      try {
        const v = await verifyAuthenticationResponse({
          response,
          expectedChallenge: ch.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          credential: {
            id: row.id,
            publicKey: row.public_key,
            counter: row.counter,
            transports: parseTransports(row.transports),
          },
          requireUserVerification: true,
        });
        verified = v.verified;
        newCounter = v.authenticationInfo.newCounter;
      } catch {
        return fail();
      }
      if (!verified) return fail();

      const user = db.prepare("SELECT id, username FROM users WHERE id = ?").get(row.user_id) as
        | { id: number; username: string }
        | undefined;
      if (!user) return fail();

      db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(
        newCounter,
        Date.now(),
        row.id,
      );
      deps.lockout.clear(key);
      deps.startSession(reply, user.id);
      return { username: user.username };
    },
  );

  // --- Verwalten (mit Sitzung) ---

  app.get("/api/auth/passkeys", async (req) => {
    const rows = db
      .prepare(
        "SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at",
      )
      .all(req.user!.id) as { id: string; name: string; created_at: number; last_used_at: number | null }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    }));
  });

  // Im Modus „passkey“ verlangt das Verwalten eine Passkey-Bestätigung in den letzten 5 Minuten.
  const needReauth = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (deps.passkeyOnly() && !req.reauthed) {
      void sendError(reply, 403, "common.reauth", "Please confirm again.");
      return true;
    }
    return false;
  };

  // --- Erneut bestätigen (mit Sitzung): ersetzt im Modus „passkey“ die Passwort-Bestätigung ---

  app.post("/api/auth/reauth/passkey/options", async (req, reply) => {
    const user = req.user!;
    const own = db.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").all(user.id) as {
      id: string;
      transports: string | null;
    }[];
    if (own.length === 0) return sendError(reply, 409, "passkeys.none", "No passkey registered.");
    const { rpID } = originInfo(req);
    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: own.map((p) => ({ id: p.id, transports: parseTransports(p.transports) as never })),
      userVerification: "required",
      timeout: 60_000,
    });
    const challengeId = put({ challenge: options.challenge, kind: "reauth", userId: user.id });
    if (!challengeId) return sendError(reply, 429, "passkeys.tooManyRequests", "Too many requests.");
    return { challengeId, options };
  });

  app.post(
    "/api/auth/reauth/passkey/verify",
    {
      schema: {
        body: {
          type: "object",
          required: ["challengeId", "response"],
          additionalProperties: false,
          properties: {
            challengeId: { type: "string", minLength: 1, maxLength: 64 },
            response: responseSchema,
          },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      const { challengeId, response } = req.body as {
        challengeId: string;
        response: AuthenticationResponseJSON;
      };
      const key = `${req.ip}|reauth|${user.id}`;
      if (deps.lockout.isLocked(key)) return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
      const fail = () => {
        deps.lockout.recordFailure(key);
        return sendError(reply, 401, "passkeys.rejected", "Passkey not accepted.");
      };

      const ch = take(challengeId, "reauth", user.id);
      if (!ch || typeof response.id !== "string") return fail();
      // Nur ein Passkey dieser Person zählt, nicht irgendeiner.
      const row = db
        .prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ? AND user_id = ?")
        .get(response.id, user.id) as PasskeyRow | undefined;
      if (!row) return fail();

      const { origin, rpID } = originInfo(req);
      let newCounter = row.counter;
      try {
        const v = await verifyAuthenticationResponse({
          response,
          expectedChallenge: ch.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          credential: {
            id: row.id,
            publicKey: row.public_key,
            counter: row.counter,
            transports: parseTransports(row.transports),
          },
          requireUserVerification: true,
        });
        if (!v.verified) return fail();
        newCounter = v.authenticationInfo.newCounter;
      } catch {
        return fail();
      }
      db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(newCounter, Date.now(), row.id);
      deps.lockout.clear(key);
      deps.markReauthed(req);
      return { ok: true, validSeconds: 300 };
    },
  );

  app.post("/api/auth/passkey/register/options", async (req, reply) => {
    if (needReauth(req, reply)) return;
    const user = req.user!;
    const existing = db
      .prepare("SELECT id, transports FROM passkeys WHERE user_id = ?")
      .all(user.id) as { id: string; transports: string | null }[];
    if (existing.length >= MAX_PASSKEYS) {
      return sendError(reply, 409, "passkeys.tooMany", "Too many passkeys.");
    }
    const { rpID } = originInfo(req);
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userName: user.username,
      userID: new TextEncoder().encode(String(user.id)),
      attestationType: "none",
      excludeCredentials: existing.map((e) => ({ id: e.id, transports: parseTransports(e.transports) })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: 60_000,
    });
    const challengeId = put({ challenge: options.challenge, kind: "register", userId: user.id });
    if (!challengeId) return sendError(reply, 429, "passkeys.tooManyRequests", "Too many requests.");
    return { challengeId, options };
  });

  app.post(
    "/api/auth/passkey/register/verify",
    {
      schema: {
        body: {
          type: "object",
          required: ["challengeId", "response"],
          additionalProperties: false,
          properties: {
            challengeId: { type: "string", minLength: 1, maxLength: 64 },
            response: responseSchema,
            name: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
      },
    },
    async (req, reply) => {
      if (needReauth(req, reply)) return;
      const user = req.user!;
      const { challengeId, response, name } = req.body as {
        challengeId: string;
        response: RegistrationResponseJSON;
        name?: string;
      };
      const ch = take(challengeId, "register", user.id);
      if (!ch) return sendError(reply, 400, "passkeys.challengeExpired", "Challenge expired.");

      const { origin, rpID } = originInfo(req);
      let info;
      try {
        const v = await verifyRegistrationResponse({
          response,
          expectedChallenge: ch.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
        });
        if (!v.verified) return sendError(reply, 400, "passkeys.rejected", "Passkey not accepted.");
        info = v.registrationInfo;
      } catch {
        return sendError(reply, 400, "passkeys.rejected", "Passkey not accepted.");
      }

      const { credential } = info;
      const label = name?.trim() || `Passkey vom ${new Date().toISOString().slice(0, 10)}`;
      try {
        db.prepare(
          `INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          credential.id,
          user.id,
          credential.publicKey,
          credential.counter,
          credential.transports ? JSON.stringify(credential.transports) : null,
          label,
          Date.now(),
        );
      } catch {
        return sendError(reply, 409, "passkeys.alreadyRegistered", "This passkey is already registered.");
      }
      return reply.code(201).send({ id: credential.id, name: label });
    },
  );

  app.delete(
    "/api/auth/passkeys/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", pattern: "^[A-Za-z0-9_-]+$", maxLength: 512 } },
        },
      },
    },
    async (req, reply) => {
      if (needReauth(req, reply)) return;
      const { id } = req.params as { id: string };
      // Ohne Passwort-Anmeldung wäre man ohne Passkey ausgesperrt.
      if (deps.passkeyOnly()) {
        const n = (db.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?").get(req.user!.id) as { n: number }).n;
        if (n <= 1) {
          return sendError(reply, 409, "passkeys.lastPasskey", "The last passkey cannot be removed while password sign-in is off.");
        }
      }
      const res = db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, req.user!.id);
      if (res.changes === 0) return sendError(reply, 404, "common.notFound", "Not found.");
      return { ok: true };
    },
  );
}
