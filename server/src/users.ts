import type { DatabaseSync } from "node:sqlite";
import { hashPassword } from "./password.js";

export const MIN_PASSWORD_LENGTH = 12;
// Buchstaben (auch Umlaute), Ziffern, Punkt, Unterstrich, Bindestrich; einzelne Leerzeichen nur zwischen den Teilen.
export const USERNAME_RE = /^(?=.{1,64}$)[\p{L}\p{M}\p{N}._-]+(?: [\p{L}\p{M}\p{N}._-]+)*$/u;
// Englischer Text für die Fehlerantwort (Rückfall, das Frontend übersetzt über den Code auth.usernameRule).
export const USERNAME_RULE_EN = "Username: 1-64 characters: letters (including umlauts), digits, dot, underscore, hyphen and single spaces between the parts.";
export const USERNAME_RULE = "Benutzername: 1–64 Zeichen: Buchstaben (auch Umlaute), Ziffern, Punkt, Unterstrich, Bindestrich und einzelne Leerzeichen zwischen den Teilen.";

// Legt den Benutzer an oder setzt das Passwort zurück und beendet alle Sitzungen.
export async function upsertUser(
  db: DatabaseSync,
  username: string,
  password: string,
): Promise<"angelegt" | "zurückgesetzt"> {
  if (!USERNAME_RE.test(username)) throw new Error(USERNAME_RULE);
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`);
  }
  const hash = await hashPassword(password);
  const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username) as
    | { id: number }
    | undefined;
  if (existing) {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, existing.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(existing.id);
    return "zurückgesetzt";
  }
  db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)").run(
    username,
    hash,
    Date.now(),
  );
  return "angelegt";
}
