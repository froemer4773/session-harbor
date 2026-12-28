import { FormEvent, useState } from "react";
import { call } from "./api";
import { confirmWithPasskey, usePasswordLogin } from "./authConfig";
import { Ico } from "./BtnIcon";
import { readError } from "./errors";
import { Key } from "./i18n";
import { useT } from "./LanguageContext";

/** Erneute Bestätigung (Passkey oder Passwort, gilt 5 Minuten) für Shell und Host-Dateien. */
export function ReauthPrompt({
  texts,
  onConfirmed,
  onUnauthorized,
}: {
  texts: { passkey: Key; password: Key; button: Key };
  onConfirmed: () => void;
  onUnauthorized: () => void;
}) {
  const t = useT();
  const passwordLogin = usePasswordLogin();
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function confirmPasskey() {
    setBusy(true);
    setMsg("");
    const c = await confirmWithPasskey();
    setBusy(false);
    if (c.ok) return onConfirmed();
    if (c.unauthorized) return onUnauthorized();
    setMsg(c.message);
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      const res = await call("POST", "/api/auth/reauth", { password });
      if (res.ok) {
        setPassword("");
        return onConfirmed();
      }
      const { code, text } = await readError(res);
      // 401 heißt hier meist „Passwort falsch“; nur bei abgelaufener Sitzung zur Anmeldung zurück.
      if (res.status === 401 && code === "common.unauthorized") return onUnauthorized();
      setMsg(res.status === 429 ? t("hostShell.tooMany") : text);
    } catch {
      setMsg(t("hostShell.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  if (passwordLogin === false) {
    return (
      <div className="term-notice shell-auth">
        <p>{t(texts.passkey)}</p>
        <button className="btn btn-primary" type="button" onClick={() => void confirmPasskey()} disabled={busy} autoFocus>
          <Ico name="fingerprint" />{t("hostShell.passkeyButton")}
        </button>
        {msg && <p role="alert">{msg}</p>}
      </div>
    );
  }
  if (passwordLogin !== true) return null;
  return (
    <form className="term-notice shell-auth" onSubmit={(e) => void confirm(e)}>
      <label className="field">
        <span>{t(texts.password)}</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
      </label>
      <button className="btn btn-primary" type="submit" disabled={busy}>
        <Ico name="open" />{t(texts.button)}
      </button>
      {msg && <p role="alert">{msg}</p>}
    </form>
  );
}
