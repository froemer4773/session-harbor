import { FormEvent, useState } from "react";
import { call, errorText } from "./api";
import { readError } from "./errors";
import { usePasswordLogin, withReauth } from "./authConfig";

// Anmeldenamen ändern. Der Server verlangt dafür eine frische Bestätigung: im Modus „nur Passkey“ per Passkey
// (wird bei Bedarf von selbst abgefragt), sonst mit dem Passwort.
export function ProfileName({
  username,
  onRenamed,
  onUnauthorized,
}: {
  username: string;
  onRenamed: (name: string) => void;
  onUnauthorized: () => void;
}) {
  const passwordLogin = usePasswordLogin();
  const [name, setName] = useState(username);
  const [password, setPassword] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const trimmed = name.trim();
  const changed = trimmed !== username;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!changed) return;
    setBusy(true);
    setMsg("");
    try {
      const send = () => call("PATCH", "/api/auth/me", { username: trimmed });
      let res: Response | undefined;
      if (passwordLogin === false) {
        res = await withReauth(send, onUnauthorized, setMsg);
        if (!res) return;
      } else {
        res = await send();
        if (res.status === 403) {
          // Mit Passwort-Anmeldung: Passwort zur Bestätigung abfragen, dann erneut senden.
          if (!password) {
            setNeedPassword(true);
            setMsg("Zur Bestätigung bitte dein Passwort eingeben.");
            return;
          }
          const re = await call("POST", "/api/auth/reauth", { password });
          if (!re.ok) {
            const { code, text } = await readError(re);
            if (re.status === 401 && code === "common.unauthorized") return onUnauthorized();
            setMsg(re.status === 429 ? "Zu viele Versuche, bitte später erneut versuchen." : text);
            return;
          }
          setPassword("");
          setNeedPassword(false);
          res = await send();
        }
      }
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      const { username: saved } = (await res.json()) as { username: string };
      setName(saved);
      setMsg(`Gespeichert. Du meldest dich künftig als „${saved}“ an.`);
      onRenamed(saved);
    } catch {
      setMsg("Keine Verbindung zum Server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="new-form" onSubmit={(e) => void submit(e)}>
      <label className="field">
        <span>Anmeldename</span>
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setMsg("");
          }}
          maxLength={64}
          required
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="username"
        />
      </label>
      {needPassword && (
        <label className="field">
          <span>Passwort zur Bestätigung</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
      )}
      <p className="muted small">1–64 Zeichen: Buchstaben (auch Umlaute), Ziffern, Punkt, Unterstrich, Bindestrich, einzelne Leerzeichen dazwischen. Passkeys und Passwort bleiben gültig.</p>
      <div className="inline-form">
        <button className="btn btn-primary" type="submit" disabled={busy || !changed || passwordLogin === null}>
          Speichern
        </button>
        {changed && (
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              setName(username);
              setMsg("");
            }}
          >
            Zurücksetzen
          </button>
        )}
      </div>
      {msg && <p role="status">{msg}</p>}
    </form>
  );
}
