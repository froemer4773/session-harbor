import { FormEvent, useState } from "react";
import { call } from "./api";
import { readError } from "./errors";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";

const MIN_LENGTH = 12;

// Passwort ändern. Die anderen angemeldeten Geräte werden dabei abgemeldet, dieses bleibt angemeldet.
export function PasswordForm({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [msg, setMsg] = useState("");
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setOk(false);
    if (next.length < MIN_LENGTH) return setMsg(t("password.tooShort", { min: MIN_LENGTH }));
    if (next !== again) return setMsg(t("password.mismatch"));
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
      setMsg(res.status === 429 ? t("authConfig.tooManyAttempts") : text);
    } catch {
      setMsg(t("authConfig.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card glass" aria-label={t("password.label")}>
      <h2>{t("password.title")}</h2>
      <form className="new-form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>{t("password.current")}</span>
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </label>
        <label className="field">
          <span>{t("password.new", { min: MIN_LENGTH })}</span>
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
        </label>
        <label className="field">
          <span>{t("password.repeat")}</span>
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Ico name="check" />{t("password.submit")}
        </button>
      </form>
      {msg && <p role="alert">{msg}</p>}
      {ok && <p role="status">{t("password.changed")}</p>}
      <p className="muted small">
        {t("password.hint")}{" "}
        <code>npm run create-admin -w server -- NAME</code>.
      </p>
    </section>
  );
}
