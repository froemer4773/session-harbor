import { FormEvent, useState } from "react";
import { call } from "./api";
import { readError } from "./errors";

const MIN_LENGTH = 12;

// Passwort ändern. Die anderen angemeldeten Geräte werden dabei abgemeldet, dieses bleibt angemeldet.
export function PasswordForm({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [msg, setMsg] = useState("");
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setOk(false);
    if (next.length < MIN_LENGTH) return setMsg(`Das neue Passwort braucht mindestens ${MIN_LENGTH} Zeichen.`);
    if (next !== again) return setMsg("Die beiden neuen Passwörter sind nicht gleich.");
    setBusy(true);
    setMsg("");
    try {
      const res = await call("POST", "/api/auth/password", { current, next });
      if (res.ok) {
        setCurrent("");
        setNext("");
        setAgain("");
        setOk(true);
        return;
      }
      const { code, text } = await readError(res);
      // 401 heißt hier meist „aktuelles Passwort falsch“; nur bei abgelaufener Sitzung zur Anmeldung zurück.
      if (res.status === 401 && code === "common.unauthorized") return onUnauthorized();
      setMsg(res.status === 429 ? "Zu viele Versuche, bitte später erneut versuchen." : text);
    } catch {
      setMsg("Keine Verbindung zum Server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card glass" aria-label="Passwort">
      <h2>Passwort ändern</h2>
      <form className="new-form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>Aktuelles Passwort</span>
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </label>
        <label className="field">
          <span>Neues Passwort (mindestens {MIN_LENGTH} Zeichen)</span>
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
        </label>
        <label className="field">
          <span>Neues Passwort wiederholen</span>
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Passwort ändern
        </button>
      </form>
      {msg && <p role="alert">{msg}</p>}
      {ok && <p role="status">Passwort geändert. Andere angemeldete Geräte wurden abgemeldet.</p>}
      <p className="muted small">
        Das Passwort bleibt als Rückfall neben den Passkeys. Ist es vergessen, hilft auf dem Pi{" "}
        <code>npm run create-admin -w server -- NAME</code>.
      </p>
    </section>
  );
}
