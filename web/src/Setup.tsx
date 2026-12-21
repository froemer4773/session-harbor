import { FormEvent, useState } from "react";

// Ersteinrichtung: Solange es noch keinen Benutzer gibt, legt man ihn hier an. Den Einrichtungscode zeigt das
// Installationsskript an; er steht auch in der Datei setup-code im Datenordner der App.
export function Setup({ onDone }: { onDone: (username: string) => void }) {
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (password !== again) return setError("Die beiden Passwörter sind nicht gleich.");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim(), username: username.trim(), password }),
      });
      if (res.ok) return onDone(((await res.json()) as { username: string }).username);
      if (res.status === 429) setError("Zu viele Versuche, bitte später erneut probieren.");
      else if (res.status === 404) setError("Die Einrichtung ist schon abgeschlossen. Lade die Seite neu und melde dich an.");
      else setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Die Einrichtung hat nicht geklappt.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login-card glass" onSubmit={submit}>
        <div className="brand">
          <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width="36" height="30" />
          <span>SessionHarbor</span>
        </div>
        <h1>Willkommen</h1>
        <p className="muted small">
          Lege deinen Zugang an. Den Einrichtungscode zeigt das Installationsskript an (er steht auch in der Datei{" "}
          <code>setup-code</code> im Datenordner der App).
        </p>
        <label className="field">
          <span>Einrichtungscode</span>
          <input className="input" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXXX-XXXXX" autoFocus required />
        </label>
        <label className="field">
          <span>Benutzername</span>
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
        </label>
        <label className="field">
          <span>Passwort (mindestens 12 Zeichen)</span>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={12} required />
        </label>
        <label className="field">
          <span>Passwort wiederholen</span>
          <input className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" minLength={12} required />
        </label>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          Zugang anlegen
        </button>
        <p className="muted small">Danach: im Profil einen Passkey anlegen und die Anmeldung bei Bedarf auf „nur Passkey“ stellen (siehe README).</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
