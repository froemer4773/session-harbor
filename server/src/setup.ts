import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply } from "fastify";
import { MIN_PASSWORD_LENGTH, USERNAME_RE, USERNAME_RULE, upsertUser } from "./users.js";

// Ersteinrichtung im Browser: Solange es keinen Benutzer gibt, erzeugt der Server einen Einrichtungscode und legt ihn
// nur in eine Datei auf dem Rechner (DATA_DIR/setup-code, 0600). Wer die App zuerst erreicht, wird dadurch nicht
// automatisch Admin: er braucht den Code, den nur die Person mit Zugriff auf den Rechner (das Installationsskript) sieht.
// Gibt es einen Benutzer, verschwindet der Weg (404) und die Datei wird gelöscht.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // ohne I, O, 0, 1
// Der Code hat 50 Bit: Raten ist aussichtslos. Gesperrt wird nur je Adresse, einen gemeinsamen Zähler gäbe es nicht,
// weil ihn sonst jeder füllen und die Einrichtung blockieren könnte.
const MAX_FAILURES_PER_ADDRESS = 5;

export function newSetupCode(): string {
  const bytes = randomBytes(10);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
  return `${chars.slice(0, 5).join("")}-${chars.slice(5).join("")}`;
}

const normalize = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();

function sameCode(given: string, expected: string): boolean {
  const a = Buffer.from(normalize(given));
  const b = Buffer.from(normalize(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface SetupDeps {
  startSession(reply: FastifyReply, userId: number): void;
  lockout: { isLocked(key: string, max?: number): boolean; recordFailure(key: string): void; clear(key: string): void };
  // Wohin der Code geschrieben wird. Ohne Angabe (Tests) bleibt er nur im Speicher.
  codeFile?: string;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Der aktuelle Einrichtungscode (null, sobald es einen Benutzer gibt). Nur für Tests. */
    setupCode(): string | null;
  }
}

export async function registerSetup(app: FastifyInstance, db: DatabaseSync, deps: SetupDeps): Promise<void> {
  const userCount = () => (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
  let code: string | null = null;

  function removeFile(): void {
    if (deps.codeFile && existsSync(deps.codeFile)) rmSync(deps.codeFile, { force: true });
  }

  function ensureCode(): string {
    if (code) return code;
    code = newSetupCode();
    if (deps.codeFile) {
      writeFileSync(deps.codeFile, code + "\n", { mode: 0o600 });
      chmodSync(deps.codeFile, 0o600);
      app.log.warn("Noch kein Benutzer: Ersteinrichtung im Browser möglich, der Einrichtungscode steht in der Datei setup-code im Datenordner.");
    }
    return code;
  }

  if (userCount() === 0) ensureCode();
  else removeFile();

  app.decorate("setupCode", () => (userCount() === 0 ? code : null));

  app.post(
    "/api/auth/setup",
    {
      schema: {
        body: {
          type: "object",
          required: ["code", "username", "password"],
          additionalProperties: false,
          properties: {
            code: { type: "string", minLength: 1, maxLength: 40 },
            username: { type: "string", minLength: 1, maxLength: 64 },
            password: { type: "string", minLength: 1, maxLength: 256 },
          },
        },
      },
    },
    async (req, reply) => {
      // Gibt es schon einen Benutzer, existiert dieser Weg nicht mehr.
      if (userCount() > 0) return reply.code(404).send({ error: "Not Found" });
      const expected = ensureCode();
      const b = req.body as { code: string; username: string; password: string };
      const perAddress = `setup|${req.ip}`;
      if (deps.lockout.isLocked(perAddress, MAX_FAILURES_PER_ADDRESS)) {
        return reply.code(429).send({ error: "zu viele Versuche" });
      }
      if (!sameCode(b.code, expected)) {
        deps.lockout.recordFailure(perAddress);
        return reply.code(401).send({ error: "Der Einrichtungscode stimmt nicht." });
      }
      if (!USERNAME_RE.test(b.username)) return reply.code(400).send({ error: USERNAME_RULE });
      if (b.password.length < MIN_PASSWORD_LENGTH) {
        return reply.code(400).send({ error: `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.` });
      }
      // Den Code sofort verbrauchen (vor dem langsamen Passwort-Hash), damit nur eine Einrichtung gelingt.
      code = null;
      try {
        await upsertUser(db, b.username, b.password);
      } catch (err) {
        ensureCode();
        return reply.code(400).send({ error: (err as Error).message });
      }
      const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(b.username) as { id: number; username: string };
      removeFile();
      deps.lockout.clear(perAddress);
      app.log.info({ user: user.username, ip: req.ip }, "Ersteinrichtung abgeschlossen, Benutzer angelegt");
      deps.startSession(reply, user.id);
      return { username: user.username };
    },
  );
}
