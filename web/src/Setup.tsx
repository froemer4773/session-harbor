import { FormEvent, useState } from "react";
import { readError } from "./errors";
import { useT } from "./LanguageContext";
import { LanguageSwitch } from "./LanguageSwitch";
import { Ico } from "./BtnIcon";

// Ersteinrichtung: Solange es noch keinen Benutzer gibt, legt man ihn hier an. Den Einrichtungscode zeigt das
// Installationsskript an; er steht auch in der Datei setup-code im Datenordner der App.
export function Setup({ onDone }: { onDone: (username: string) => void }) {
  const t = useT();
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (password !== again) return setError(t("setup.mismatch"));
    setBusy(true);
    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim(), username: username.trim(), password }),
      });
      if (res.ok) return onDone(((await res.json()) as { username: string }).username);
      if (res.status === 429) setError(t("login.tooManyAttempts"));
      else if (res.status === 404) setError(t("setup.alreadyDone"));
      else setError((await readError(res)).text);
    } catch {
      setError(t("app.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <form className="login-card glass" onSubmit={submit}>
        <div className="brand">
          <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width="36" height="30" />
          <span>SessionHarbor</span>
        </div>
        <h1>{t("setup.title")}</h1>
        <p className="muted small">
          {t("setup.intro")} <code>setup-code</code>
          {t("setup.introEnd")}
        </p>
        <label className="field">
          <span>{t("setup.code")}</span>
          <input className="input" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXXX-XXXXX" autoFocus required />
        </label>
        <label className="field">
          <span>{t("login.username")}</span>
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
        </label>
        <label className="field">
          <span>{t("setup.password")}</span>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={12} required />
        </label>
        <label className="field">
          <span>{t("setup.again")}</span>
          <input className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" minLength={12} required />
        </label>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          <Ico name="check" />{t("setup.submit")}
        </button>
        <p className="muted small">{t("setup.next")}</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
