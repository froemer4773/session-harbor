import { FormEvent, useState } from "react";
import { call } from "./api";
import { readError } from "./errors";
import { confirmWithPasskey, usePasswordLogin } from "./authConfig";
import { ConnState, TerminalCore } from "./TerminalCore";
import { HostEntry } from "./useHosts";

const STATUS_TEXT: Record<ConnState, string> = {
  verbinde: "verbinde …",
  verbunden: "● verbunden",
  getrennt: "○ getrennt, verbinde erneut …",
};

// Reiter „Shell“: normales Terminal auf dem Host (nicht in einer tmux-Session), zum Beispiel für Updates.
// Vor dem Öffnen verlangt der Server das Passwort erneut (Close-Code 4401).
export function HostShell({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const hostId = host.id;
  const [conn, setConn] = useState<ConnState>("verbinde");
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const passwordLogin = usePasswordLogin();

  function reconnect() {
    setClosedCode(null);
    setConn("verbinde");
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
      setMsg(res.status === 429 ? "Zu viele Versuche, bitte später erneut versuchen." : text);
    } catch {
      setMsg("Keine Verbindung zum Server.");
    } finally {
      setBusy(false);
    }
  }

  const needAuth = closedCode === 4401;
  const gone = closedCode === 4404;
  const ended = closedCode === 1000;
  const setupFailed = closedCode === 4410;
  const status = needAuth
    ? "○ Bestätigung nötig"
    : gone
      ? "Host nicht gefunden"
      : ended
        ? "○ Shell beendet"
        : setupFailed
          ? "✗ nicht vorbereitet"
          : closedCode !== null
            ? "○ getrennt"
            : STATUS_TEXT[conn];

  return (
    <section className="term-panel glass" aria-label={`Shell auf ${host.name}`}>
      <div className="term-head">
        <div className="term-title">
          <h2>Shell auf {host.name}</h2>
          <div className="term-sub">
            {host.kind === "ssh"
              ? `Anmeldung per SSH als ${host.username}@${host.address}, nicht in tmux`
              : "Normale Eingabeaufforderung des App-Benutzers, nicht in tmux"}
          </div>
        </div>
        <span className={"status " + (conn === "verbunden" && closedCode === null ? "on" : "off")} role="status">
          {status}
        </span>
      </div>
      {needAuth && passwordLogin === false && (
        <div className="term-notice shell-auth">
          <p>Bestätige dich mit deinem Passkey, um die Shell zu öffnen (gilt 5 Minuten).</p>
          <button className="btn btn-primary" type="button" onClick={() => void confirmPasskey()} disabled={busy} autoFocus>
            Mit Passkey bestätigen
          </button>
          {msg && <p role="alert">{msg}</p>}
        </div>
      )}
      {needAuth && passwordLogin === true && (
        <form className="term-notice shell-auth" onSubmit={(e) => void confirm(e)}>
          <label className="field">
            <span>Passwort bestätigen, um die Shell zu öffnen (gilt 5 Minuten)</span>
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
            Shell öffnen
          </button>
          {msg && <p role="alert">{msg}</p>}
        </form>
      )}
      {(ended || (closedCode !== null && !needAuth && !gone)) && (
        <div className="term-notice">
          {setupFailed && <p role="alert">Die Verbindung konnte nicht vorbereitet werden (SSH-Schlüssel oder ssh fehlen?). Details stehen im Log des Dienstes.</p>}
          <button className="btn btn-primary" onClick={reconnect}>
            Neue Shell öffnen
          </button>
        </div>
      )}
      {!needAuth && !gone && (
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
