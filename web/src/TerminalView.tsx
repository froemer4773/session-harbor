import { useState } from "react";
import { Key } from "./i18n";
import { useT } from "./LanguageContext";
import { ConnState, TerminalCore } from "./TerminalCore";
import { goto, hostHref, terminalHref } from "./router";
import { Session, useSessions } from "./useSessions";

type State = "connecting" | "connected" | "disconnected" | "notRunning" | "notFound" | "ended" | "hostGone";

// Anzeigetexte aus dem Wörterbuch; die Zustände sind interne Kennungen.
const STATUS_KEY = {
  connecting: "terminalView.connecting",
  connected: "terminalView.connected",
  disconnected: "terminalView.disconnected",
  notRunning: "terminalView.notRunning",
  notFound: "terminalView.notFound",
  ended: "terminalView.ended",
  hostGone: "terminalView.hostGone",
} as const satisfies Record<State, Key>;

export function TerminalView({ session, onUnauthorized }: { session: Session; onUnauthorized: () => void }) {
  const t = useT();
  const { id, name } = session;
  const { sessions, act } = useSessions();
  const [conn, setConn] = useState<ConnState>("connecting");
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const state: State =
    closedCode === 4404 ? "notFound" : closedCode === 4410 ? "hostGone" : closedCode === 4409 ? "notRunning" : closedCode !== null ? "ended" : conn;

  function reconnect() {
    setClosedCode(null);
    setAttempt((a) => a + 1);
  }

  async function startAndConnect() {
    await fetch(`/api/sessions/${id}/start`, { method: "POST" });
    reconnect();
  }

  async function restart() {
    if (await act("POST", `/api/sessions/${id}/restart`)) reconnect();
  }

  const running = session.status === "läuft";
  const flags = [session.autostart ? t("terminalView.autostartOn") : t("terminalView.autostartOff"), session.resume ? t("terminalView.resume") : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="term-panel glass" aria-label={t("terminalView.aria", { name })}>
      <div className="term-head">
        <a className="btn btn-ghost btn-icon only-mobile" href={hostHref(session.hostId)} aria-label={t("terminalView.back")}>
          ←
        </a>
        <div className="term-title">
          <h1 className="only-desktop">{name}</h1>
          <select
            className="session-switch only-mobile"
            value={id}
            aria-label={t("terminalView.switch")}
            onChange={(e) => goto(terminalHref(Number(e.target.value)))}
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <div className="term-sub only-desktop">{flags}</div>
        </div>
        <span className={"status " + (state === "connected" ? "on" : "off")} role="status">
          {t(STATUS_KEY[state])}
        </span>
        <div className="term-actions only-desktop">
          {running ? (
            <>
              <button className="btn" onClick={() => void restart()}>
                {t("terminalView.restart")}
              </button>
              <button className="btn btn-danger" onClick={() => void act("POST", `/api/sessions/${id}/stop`)}>
                {t("terminalView.stop")}
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              {t("terminalView.start")}
            </button>
          )}
        </div>
      </div>
      {(state === "notRunning" || state === "ended" || state === "disconnected" || state === "hostGone") && (
        <div className="term-notice">
          {state === "notRunning" ? (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              {t("terminalView.startAndConnect")}
            </button>
          ) : (
            <button className="btn" onClick={reconnect}>
              {t("terminalView.reconnect")}
            </button>
          )}
        </div>
      )}
      <TerminalCore
        path={`/api/sessions/${id}/terminal`}
        attempt={attempt}
        onState={setConn}
        onClosed={setClosedCode}
        onUnauthorized={onUnauthorized}
      />
    </section>
  );
}
