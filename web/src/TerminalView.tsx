import { useState } from "react";
import { ConnState, TerminalCore } from "./TerminalCore";
import { goto, hostHref, terminalHref } from "./router";
import { Session, useSessions } from "./useSessions";

type State = "verbinde" | "verbunden" | "getrennt" | "nicht-laufend" | "nicht-gefunden" | "beendet" | "host-weg";

const STATUS_TEXT: Record<State, string> = {
  verbinde: "verbinde …",
  verbunden: "● verbunden",
  getrennt: "○ getrennt, verbinde erneut …",
  "nicht-laufend": "○ Claude Code läuft nicht",
  "nicht-gefunden": "Session nicht gefunden",
  beendet: "○ Verbindung beendet",
  "host-weg": "? Host nicht erreichbar",
};

export function TerminalView({ session, onUnauthorized }: { session: Session; onUnauthorized: () => void }) {
  const { id, name } = session;
  const { sessions, act } = useSessions();
  const [conn, setConn] = useState<ConnState>("verbinde");
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const state: State =
    closedCode === 4404 ? "nicht-gefunden" : closedCode === 4410 ? "host-weg" : closedCode === 4409 ? "nicht-laufend" : closedCode !== null ? "beendet" : conn;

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
  const flags = [session.autostart ? "Autostart an" : "Autostart aus", session.resume ? "Gespräch fortsetzen" : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="term-panel glass" aria-label={`Claude Code Session ${name}`}>
      <div className="term-head">
        <a className="btn btn-ghost btn-icon only-mobile" href={hostHref(session.hostId)} aria-label="Zurück zur Liste der Claude Code Sessions">
          ←
        </a>
        <div className="term-title">
          <h1 className="only-desktop">{name}</h1>
          <select
            className="session-switch only-mobile"
            value={id}
            aria-label="Claude Code Session wechseln"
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
        <span className={"status " + (state === "verbunden" ? "on" : "off")} role="status">
          {STATUS_TEXT[state]}
        </span>
        <div className="term-actions only-desktop">
          {running ? (
            <>
              <button className="btn" onClick={() => void restart()}>
                Neustart
              </button>
              <button className="btn btn-danger" onClick={() => void act("POST", `/api/sessions/${id}/stop`)}>
                Stopp
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              Starten
            </button>
          )}
        </div>
      </div>
      {(state === "nicht-laufend" || state === "beendet" || state === "getrennt" || state === "host-weg") && (
        <div className="term-notice">
          {state === "nicht-laufend" ? (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              Starten und verbinden
            </button>
          ) : (
            <button className="btn" onClick={reconnect}>
              Neu verbinden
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
