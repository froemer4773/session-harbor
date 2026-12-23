import { FormEvent, useState } from "react";
import { call } from "./api";
import { readError } from "./errors";
import { Key } from "./i18n";
import { confirmWithPasskey, usePasswordLogin } from "./authConfig";
import { useT } from "./LanguageContext";
import { ConnState, TerminalCore } from "./TerminalCore";
import { HostEntry } from "./useHosts";
import { Ico } from "./BtnIcon";

// Die Verbindungszustände (`ConnState`) sind Schnittstellenwerte; angezeigt wird der Text aus dem Wörterbuch.
const STATUS_KEY = {
  connecting: "hostShell.connecting",
  connected: "hostShell.connected",
  disconnected: "hostShell.reconnecting",
} as const satisfies Record<ConnState, Key>;

// Reiter „Shell“: normales Terminal auf dem Host (nicht in einer tmux-Session), zum Beispiel für Updates.
// Vor dem Öffnen verlangt der Server das Passwort erneut (Close-Code 4401).
export function HostShell({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const t = useT();
  const hostId = host.id;
  const [conn, setConn] = useState<ConnState>("connecting");
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Vom Nutzer getrennt: die Shell wird beendet und verbindet nicht von selbst neu.
  const [detached, setDetached] = useState(false);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const passwordLogin = usePasswordLogin();

  function reconnect() {
    setDetached(false);
    setClosedCode(null);
    setConn("connecting");
    setAttempt((a) => a + 1);
  }

  async function confirmPasskey() {
    setBusy(true);
    setMsg("");
    const c = await confirmWithPasskey();
    setBusy(false);
    if (c.ok) return reconnect();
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
        return reconnect();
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

  const needAuth = closedCode === 4401;
  const gone = closedCode === 4404;
  const ended = closedCode === 1000;
  const setupFailed = closedCode === 4410;
  const status = detached
    ? t("hostShell.detached")
    : needAuth
    ? t("hostShell.needConfirm")
    : gone
      ? t("hostShell.notFound")
      : ended
        ? t("hostShell.ended")
        : setupFailed
          ? t("hostShell.notPrepared")
          : closedCode !== null
            ? t("hostShell.disconnected")
            : t(STATUS_KEY[conn]);

  return (
    <section className="term-panel glass" aria-label={t("hostShell.aria", { name: host.name })}>
      <div className="term-head">
        <div className="term-title">
          <h2>{t("hostShell.title", { name: host.name })}</h2>
          <div className="term-sub">
            {host.kind === "ssh"
              ? t("hostShell.subSsh", { target: `${host.username}@${host.address}` })
              : t("hostShell.subLocal")}
          </div>
        </div>
        <span className={"status " + (conn === "connected" && closedCode === null && !detached ? "on" : "off")} role="status">
          {status}
        </span>
        {!detached && !needAuth && !gone && closedCode === null && (
          <button className="btn" title={t("hostShell.disconnectTitle")} onClick={() => setDetached(true)}>
            <Ico name="unplug" />
            <span className="btn-label">{t("hostShell.disconnect")}</span>
          </button>
        )}
      </div>
      {needAuth && passwordLogin === false && (
        <div className="term-notice shell-auth">
          <p>{t("hostShell.passkeyPrompt")}</p>
          <button className="btn btn-primary" type="button" onClick={() => void confirmPasskey()} disabled={busy} autoFocus>
            <Ico name="fingerprint" />{t("hostShell.passkeyButton")}
          </button>
          {msg && <p role="alert">{msg}</p>}
        </div>
      )}
      {needAuth && passwordLogin === true && (
        <form className="term-notice shell-auth" onSubmit={(e) => void confirm(e)}>
          <label className="field">
            <span>{t("hostShell.passwordLabel")}</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              required
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Ico name="open" />{t("hostShell.open")}
          </button>
          {msg && <p role="alert">{msg}</p>}
        </form>
      )}
      {(detached || ended || (closedCode !== null && !needAuth && !gone)) && (
        <div className="term-notice">
          {setupFailed && <p role="alert">{t("hostShell.setupFailed")}</p>}
          <button className="btn btn-primary" onClick={reconnect}>
            <Ico name="plus" />{t("hostShell.newShell")}
          </button>
        </div>
      )}
      {!needAuth && !gone && !detached && (
        <TerminalCore
          path={`/api/hosts/${hostId}/shell`}
          attempt={attempt}
          onState={setConn}
          onClosed={setClosedCode}
          onUnauthorized={onUnauthorized}
        />
      )}
    </section>
  );
}
