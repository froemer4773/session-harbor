import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { addressKey } from "./address.js";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply } from "fastify";
import { MIN_PASSWORD_LENGTH, USERNAME_RE, USERNAME_RULE, USERNAME_RULE_EN, upsertUser } from "./users.js";
import { sendError } from "./errors.js";

// Ersteinrichtung im Browser: Solange es keinen Benutzer gibt, erzeugt der Server einen Einrichtungscode und legt ihn
// nur in eine Datei auf dem Rechner (DATA_DIR/setup-code, 0600). Wer die App zuerst erreicht, wird dadurch nicht
// automatisch Admin: er braucht den Code, den nur die Person mit Zugriff auf den Rechner (das Installationsskript) sieht.
// Gibt es einen Benutzer, verschwindet der Weg (404) und die Datei wird gelöscht.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // ohne I, O, 0, 1
// Der Code hat 50 Bit: Raten ist aussichtslos. Gesperrt wird nur je Adresse, einen gemeinsamen Zähler gäbe es nicht,
// weil ihn sonst jeder füllen und die Einrichtung blockieren könnte.
const MAX_FAILURES_PER_ADDRESS = 5;

/**
 * Ordnet einen Fehler von `upsertUser` einem Fehlercode zu. Die Regeln für Name und Passwort prüft die Route
 * schon vorher, hier landet im Alltag nur Unerwartetes (z. B. ein Datenbankfehler): kein Rohtext an den Browser.
 */
export function setupFailure(err: unknown): { code: string; message: string; params?: Record<string, number> } {
  const text = err instanceof Error ? err.message : "";
  if (text === USERNAME_RULE) return { code: "auth.usernameRule", message: USERNAME_RULE_EN };
  if (text.startsWith("Passwort muss mindestens")) {
    return {
      code: "auth.passwordTooShort",
      message: `The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      params: { min: MIN_PASSWORD_LENGTH },
    };
  }
  return { code: "setup.failed", message: "Setup failed." };
}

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
      if (userCount() > 0) return sendError(reply, 404, "common.notFound", "Not found.");
      const expected = ensureCode();
      const b = req.body as { code: string; username: string; password: string };
      const perAddress = `setup|${addressKey(req.ip)}`;
      if (deps.lockout.isLocked(perAddress, MAX_FAILURES_PER_ADDRESS)) {
        return sendError(reply, 429, "common.tooManyAttempts", "Too many attempts. Please try again later.");
      }
      if (!sameCode(b.code, expected)) {
        deps.lockout.recordFailure(perAddress);
        return sendError(reply, 401, "setup.codeWrong", "The setup code is wrong.");
      }
      if (!USERNAME_RE.test(b.username)) return sendError(reply, 400, "auth.usernameRule", USERNAME_RULE_EN);
      if (b.password.length < MIN_PASSWORD_LENGTH) {
        return sendError(reply, 400, "auth.passwordTooShort", `The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`, { min: MIN_PASSWORD_LENGTH });
      }
      // Den Code sofort verbrauchen (vor dem langsamen Passwort-Hash), damit nur eine Einrichtung gelingt.
      code = null;
      try {
        await upsertUser(db, b.username, b.password);
      } catch (err) {
        ensureCode();
        const f = setupFailure(err);
        return sendError(reply, 400, f.code, f.message, f.params);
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
