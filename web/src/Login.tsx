import { FormEvent, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { useAuthConfig } from "./authConfig";
import { LanguageSwitch } from "./LanguageSwitch";
import { useT } from "./LanguageContext";
import { Setup } from "./Setup";
import { describeWebAuthnError } from "./Passkeys";
import { Ico } from "./BtnIcon";

export function Login({ onLogin }: { onLogin: (username: string) => void }) {
  const t = useT();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const config = useAuthConfig();
  const passwordLogin = config ? config.passwordLogin : null;
  const passkeyOk = browserSupportsWebAuthn();

  async function passkeyLogin() {
    setError("");
    try {
      const optRes = await fetch("/api/auth/passkey/login/options", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!optRes.ok) {
        setError(t("login.passkeyUnavailable"));
        return;
      }
      const { challengeId, options } = (await optRes.json()) as { challengeId: string; options: never };
      const response = await startAuthentication({ optionsJSON: options });
      const res = await fetch("/api/auth/passkey/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId, response }),
      });
      if (res.ok) onLogin(((await res.json()) as { username: string }).username);
      else if (res.status === 429) setError(t("login.tooManyAttempts"));
      else setError(t("login.passkeyRejected"));
    } catch (err) {
      setError(describeWebAuthnError(err, t("login.passkeyFailed")));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    let res: Response;
    try {
      res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
    } catch {
      return setError(t("app.noConnection"));
    }
    if (res.ok) {
      onLogin(((await res.json()) as { username: string }).username);
    } else if (res.status === 429) {
      setError(t("login.tooManyAttempts"));
    } else {
      setError(t("login.badCredentials"));
    }
  }

  if (config?.setupRequired) return <Setup onDone={onLogin} />;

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
        <h1>{t("login.title")}</h1>
        {passwordLogin === null ? (
          <p className="muted">{t("boot.loading")}</p>
        ) : passwordLogin ? (
          <>
            <label className="field">
              <span>{t("login.username")}</span>
              <input
                className="input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
              />
            </label>
            <label className="field">
              <span>{t("login.password")}</span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <button className="btn btn-primary btn-block" type="submit">
              <Ico name="login" />{t("login.submit")}
            </button>
            {passkeyOk && (
              <button className="btn btn-block" type="button" onClick={() => void passkeyLogin()}>
                <Ico name="fingerprint" />{t("login.withPasskey")}
              </button>
            )}
          </>
        ) : passkeyOk ? (
          <button className="btn btn-primary btn-block" type="button" onClick={() => void passkeyLogin()} autoFocus>
            <Ico name="fingerprint" />{t("login.withPasskey")}
          </button>
        ) : (
          <p role="alert">
            {t("login.noPasskeySupport")}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
