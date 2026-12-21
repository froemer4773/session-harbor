import type { DatabaseSync } from "node:sqlite";

// Wie man sich anmelden darf. „password“: Passwort und Passkey. „passkey“: nur Passkey, die Passwort-Wege der
// App (Anmeldung, Passwort ändern, Passwort-Bestätigung) sind dann abgeschaltet. Umgestellt wird nur auf dem Pi
// per `npm run login-mode`, nie über die App. Der Wert wird bei jeder Anfrage aus der Datenbank gelesen,
// eine Änderung wirkt also sofort.
export type LoginMode = "password" | "passkey";

export function getLoginMode(db: DatabaseSync): LoginMode {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'login_mode'").get() as
    | { value: string }
    | undefined;
  return row?.value === "passkey" ? "passkey" : "password";
}

export function setLoginMode(db: DatabaseSync, mode: LoginMode): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('login_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(mode);
}

export function countPasskeys(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM passkeys").get() as { n: number }).n;
}

// Stellt um. „passkey“ nur, wenn mindestens ein Passkey existiert (sonst sperrt man sich aus); dabei enden alle
// Sitzungen, auch die per Passwort angemeldeten.
export function switchLoginMode(
  db: DatabaseSync,
  mode: LoginMode,
): { ok: true; endedSessions: number } | { ok: false; reason: string } {
  if (mode === "passkey") {
    if (countPasskeys(db) === 0) {
      return {
        ok: false,
        reason: "Es ist noch kein Passkey registriert. Erst in der App im Profil einen Passkey anlegen.",
      };
    }
    setLoginMode(db, mode);
    const res = db.prepare("DELETE FROM sessions").run();
    return { ok: true, endedSessions: Number(res.changes) };
  }
  setLoginMode(db, mode);
  return { ok: true, endedSessions: 0 };
}
