import { useState } from "react";
import { Key } from "./i18n";
import { Files } from "./Files";
import { homeFolder } from "./filesApi";
import { ReauthPrompt } from "./ReauthPrompt";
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
  const [showFiles, setShowFiles] = useState(false);

  function reconnect() {
    setDetached(false);
    setClosedCode(null);
    setConn("connecting");
    setAttempt((a) => a + 1);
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
        {!needAuth && !gone && (
          <button className="btn" aria-label={t("files.openAria", { name: host.name })} onClick={() => setShowFiles(true)}>
            <Ico name="files" />
            <span className="btn-label">{t("files.open")}</span>
          </button>
        )}
        {!detached && !needAuth && !gone && closedCode === null && (
          <button className="btn" title={t("hostShell.disconnectTitle")} onClick={() => setDetached(true)}>
            <Ico name="unplug" />
            <span className="btn-label">{t("hostShell.disconnect")}</span>
          </button>
        )}
      </div>
      {needAuth && (
        <ReauthPrompt
          texts={{ passkey: "hostShell.passkeyPrompt", password: "hostShell.passwordLabel", button: "hostShell.open" }}
          onConfirmed={reconnect}
          onUnauthorized={onUnauthorized}
        />
      )}
      {showFiles && (
        <Files
          source={{
            base: `/api/hosts/${hostId}/files`,
            title: t("files.title", { name: host.name }),
            rootLabel: "/",
            hostId,
            startDir: () => homeFolder(`/api/hosts/${hostId}/files`),
            onUnauthorized,
          }}
          onClose={() => setShowFiles(false)}
        />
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
