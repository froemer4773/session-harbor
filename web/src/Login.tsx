import { FormEvent, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { useAuthConfig } from "./authConfig";
import { Setup } from "./Setup";
import { describeWebAuthnError } from "./Passkeys";

export function Login({ onLogin }: { onLogin: (username: string) => void }) {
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
        setError("Passkey-Anmeldung ist gerade nicht möglich.");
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
      else if (res.status === 429) setError("Zu viele Versuche, bitte später erneut probieren.");
      else setError("Dieser Passkey wurde nicht akzeptiert.");
    } catch (err) {
      setError(describeWebAuthnError(err, "Die Passkey-Anmeldung hat nicht geklappt."));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      onLogin(((await res.json()) as { username: string }).username);
    } else if (res.status === 429) {
      setError("Zu viele Versuche, bitte später erneut probieren.");
    } else {
      setError("Benutzername oder Passwort falsch.");
    }
  }

  if (config?.setupRequired) return <Setup onDone={onLogin} />;

  return (
    <div className="login-wrap">
      <form className="login-card glass" onSubmit={submit}>
        <div className="brand">
          <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width="36" height="30" />
          <span>SessionHarbor</span>
        </div>
        <h1>Anmelden</h1>
        {passwordLogin === null ? (
          <p className="muted">lade …</p>
        ) : passwordLogin ? (
          <>
            <label className="field">
              <span>Benutzername</span>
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
              <span>Passwort</span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <button className="btn btn-primary btn-block" type="submit">
              Anmelden
            </button>
            {passkeyOk && (
              <button className="btn btn-block" type="button" onClick={() => void passkeyLogin()}>
                Mit Passkey anmelden
              </button>
            )}
          </>
        ) : passkeyOk ? (
          <button className="btn btn-primary btn-block" type="button" onClick={() => void passkeyLogin()} autoFocus>
            Mit Passkey anmelden
          </button>
        ) : (
          <p role="alert">
            Dieser Browser unterstützt keine Passkeys. Die Anmeldung geht nur per Passkey, bitte öffne die Seite in
            einem aktuellen Browser auf einem Gerät mit Passkey.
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
