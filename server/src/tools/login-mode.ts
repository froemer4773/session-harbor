// Stellt die Anmeldeart ein. Nur auf dem Pi, die App selbst kann das nie.
//   npm run login-mode -w server -- status     zeigt den Stand
//   npm run login-mode -w server -- passkey    nur Passkey (Passwort-Wege der App aus, alle Sitzungen enden)
//   npm run login-mode -w server -- password   Passwort und Passkey (Fallback)
// Das Passwort bleibt in der Datenbank erhalten; Zurücksetzen weiterhin mit create-admin.
import { dbFile } from "../config.js";
import { openDb } from "../db.js";
import { countPasskeys, getLoginMode, switchLoginMode } from "../loginMode.js";

function userNames(db: ReturnType<typeof openDb>): string[] {
  return (db.prepare("SELECT username FROM users ORDER BY id").all() as { username: string }[]).map((r) => r.username);
}

const arg = process.argv[2];
// Genau ein Argument: ein zusätzliches Wort (z. B. „status -- passkey“) würde sonst stillschweigend ignoriert.
if (process.argv.length !== 3 || (arg !== "status" && arg !== "passkey" && arg !== "password")) {
  console.error("Aufruf: npm run login-mode -w server -- status|passkey|password");
  process.exit(2);
}

const db = openDb(dbFile());
if (arg === "status") {
  console.log(`Anmeldung: ${getLoginMode(db) === "passkey" ? "nur Passkey" : "Passwort und Passkey"}`);
  console.log(`Registrierte Passkeys: ${countPasskeys(db)}`);
  console.log(`Anmeldename: ${userNames(db).join(", ") || "(kein Benutzer)"} (für create-admin genau so schreiben)`);
  process.exit(0);
}

const r = switchLoginMode(db, arg);
if (!r.ok) {
  console.error(r.reason);
  process.exit(1);
}
console.log(
  arg === "passkey"
    ? `Anmeldung jetzt nur per Passkey. ${r.endedSessions} Sitzung(en) beendet, bitte neu mit Passkey anmelden.`
    : "Anmeldung jetzt mit Passwort und Passkey.",
);
