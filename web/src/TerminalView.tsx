import { useRef, useState } from "react";
import { Key } from "./i18n";
import { useT } from "./LanguageContext";
import { ConnState, PasteFn, TerminalCore } from "./TerminalCore";
import { PaletteSheet } from "./PaletteSheet";
import { Files, sessionSource } from "./Files";
import { filesAvailable } from "./filesModel";
import { goto, hostHref, terminalHref } from "./router";
import { Session, sessionLabel, useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

type State = "connecting" | "connected" | "disconnected" | "detached" | "notRunning" | "notFound" | "ended" | "hostGone";

// Anzeigetexte aus dem Wörterbuch; die Zustände sind interne Kennungen.
const STATUS_KEY = {
  connecting: "terminalView.connecting",
  connected: "terminalView.connected",
  disconnected: "terminalView.disconnected",
  detached: "terminalView.detached",
  notRunning: "terminalView.notRunning",
  notFound: "terminalView.notFound",
  ended: "terminalView.ended",
  hostGone: "terminalView.hostGone",
} as const satisfies Record<State, Key>;

export function TerminalView({ session, onUnauthorized }: { session: Session; onUnauthorized: () => void }) {
  const t = useT();
  const { id } = session;
  const name = sessionLabel(session);
  const { sessions, act } = useSessions();
  const [conn, setConn] = useState<ConnState>("connecting");
  const [closedCode, setClosedCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Vom Nutzer getrennt: das Terminal ist abgebaut und verbindet nicht von selbst neu. Die Session läuft in tmux weiter.
  const [detached, setDetached] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [palette, setPalette] = useState(false);
  const files = filesAvailable(session);
  const pasteRef = useRef<PasteFn | null>(null);
  const state: State = detached
    ? "detached"
    : closedCode === 4404
      ? "notFound"
      : closedCode === 4410
        ? "hostGone"
        : closedCode === 4409
          ? "notRunning"
          : closedCode !== null
            ? "ended"
            : conn;

  function reconnect() {
    setDetached(false);
    setClosedCode(null);
    setAttempt((a) => a + 1);
  }

  async function startAndConnect() {
    try {
      await fetch(`/api/sessions/${id}/start`, { method: "POST" });
    } catch {
      // Keine Verbindung: reconnect() zeigt gleich selbst, dass die Verbindung fehlt.
    }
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
          <Ico name="back" />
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
                {sessionLabel(s)}
              </option>
            ))}
          </select>
          <div className="term-sub only-desktop">{[session.displayName ? session.name : null, flags].filter(Boolean).join(" · ")}</div>
        </div>
        <span className={"status " + (state === "connected" ? "on" : "off")} role="status">
          {t(STATUS_KEY[state])}
        </span>
        {!detached && closedCode === null && (
          <button className="btn" title={t("palette.openTitle")} onClick={() => {
              // Die Bildschirmtastatur schließen, damit das Blatt Platz hat.
              (document.activeElement as HTMLElement | null)?.blur?.();
              setPalette(true);
            }}>
            <Ico name="keys" />
            <span className="btn-label">{t("palette.open")}</span>
          </button>
        )}
        <button
          className="btn"
          disabled={!files.ok}
          title={files.ok ? undefined : t(files.reason)}
          aria-label={t("files.openAria", { name })}
          onClick={() => {
            // Die Bildschirmtastatur schließen, damit das Blatt Platz hat.
            (document.activeElement as HTMLElement | null)?.blur?.();
            setShowFiles(true);
          }}
        >
          <Ico name="files" />
          <span className="btn-label">{t("files.open")}</span>
        </button>
        {!detached && closedCode === null && (
          <button className="btn" title={t("terminalView.disconnectTitle")} onClick={() => setDetached(true)}>
            <Ico name="unplug" />
            <span className="btn-label">{t("terminalView.disconnect")}</span>
          </button>
        )}
        <div className="term-actions only-desktop">
          {running ? (
            <>
              <button className="btn" onClick={() => void restart()}>
                <Ico name="restart" />
                {t("terminalView.restart")}
              </button>
              <button className="btn btn-danger" onClick={() => void act("POST", `/api/sessions/${id}/stop`)}>
                <Ico name="stop" />
                {t("terminalView.stop")}
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              <Ico name="play" />
              {t("terminalView.start")}
            </button>
          )}
        </div>
      </div>
      {showFiles && <Files source={sessionSource(session, t)} onClose={() => setShowFiles(false)} />}
      {(state === "notRunning" || state === "ended" || state === "disconnected" || state === "hostGone" || state === "detached") && (
        <div className="term-notice">
          {state === "notRunning" ? (
            <button className="btn btn-primary" onClick={() => void startAndConnect()}>
              <Ico name="play" />
              {t("terminalView.startAndConnect")}
            </button>
          ) : (
            <button className="btn" onClick={reconnect}>
              <Ico name="refresh" />
              {t("terminalView.reconnect")}
            </button>
          )}
        </div>
      )}
      {!detached && (
        <TerminalCore
          path={`/api/sessions/${id}/terminal`}
          attempt={attempt}
          onState={setConn}
          onClosed={setClosedCode}
          onUnauthorized={onUnauthorized}
          registerPaste={(fn) => {
            pasteRef.current = fn;
          }}
        />
      )}
      {palette && <PaletteSheet onUse={(text, send) => pasteRef.current?.(text, send)} onClose={() => setPalette(false)} />}
    </section>
  );
}
