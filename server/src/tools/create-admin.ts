// Legt den Admin-Benutzer an oder setzt sein Passwort zurück (beendet dabei alle Sitzungen).
// Aufruf auf dem Pi in einer interaktiven Shell: npm run create-admin -w server -- NAME
import { dbFile } from "../config.js";
import { openDb } from "../db.js";
import { MIN_PASSWORD_LENGTH, upsertUser } from "../users.js";

function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

const username = process.argv[2];
if (!username || process.argv.length > 3) {
  console.error("Aufruf: npm run create-admin -w server -- BENUTZERNAME");
  process.exit(2);
}
if (!process.stdin.isTTY) {
  console.error("Braucht ein interaktives Terminal (Passwort wird verdeckt abgefragt).");
  process.exit(2);
}

// Der Anmeldename lässt sich in der App ändern. Ein anderer Name als der heutige würde still einen zweiten
// Benutzer anlegen statt das Passwort des vorhandenen zurückzusetzen, deshalb wird das hier verweigert.
const db = openDb(dbFile());
const existing = (db.prepare("SELECT username FROM users ORDER BY id").all() as { username: string }[]).map((r) => r.username);
if (existing.length > 0 && !existing.some((n) => n.toLowerCase() === username.toLowerCase())) {
  console.error(`Es gibt schon einen Benutzer: ${existing.join(", ")}. Zum Zurücksetzen genau diesen Namen angeben; „${username}“ würde einen zweiten Benutzer anlegen und wird nicht angelegt.`);
  process.exit(1);
}

const pw1 = await askHidden(`Passwort (mind. ${MIN_PASSWORD_LENGTH} Zeichen): `);
const pw2 = await askHidden("Passwort wiederholen: ");
if (pw1 !== pw2) {
  console.error("Die Passwörter stimmen nicht überein.");
  process.exit(1);
}

try {
  const result = await upsertUser(db, username, pw1);
  console.log(`Benutzer „${username}“ ${result}.`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
