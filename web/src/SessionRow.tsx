import { useState } from "react";
import { Session, useSessions } from "./useSessions";
import { terminalHref } from "./router";

export const statusText = (running: boolean) => (running ? "● läuft" : "○ beendet");

// Für Sessions auf einem Host, der gerade nicht antwortet.
export const sessionStatusText = (s: { status: string }) => (s.status === "unbekannt" ? "? Host nicht erreichbar" : statusText(s.status === "läuft"));

export function SessionRow({ s }: { s: Session }) {
  const { act, remove } = useSessions();
  const [open, setOpen] = useState(false);
  const running = s.status === "läuft";
  const unknown = s.status === "unbekannt";
  const flags = [s.autostart && "Autostart", s.resume && "fortsetzen"].filter(Boolean).join(" · ");

  return (
    <li className={"session-row" + (running ? "" : " is-stopped")}>
      <div className="session-main">
        <div className="session-info">
          <div className="session-name">{s.name}</div>
          <div className="session-meta">
            {s.folder}
            {flags && ` · ${flags}`}
          </div>
        </div>
        <span className={"status " + (running ? "on" : "off")}>{sessionStatusText(s)}</span>
        {running ? (
          <a className="btn btn-primary" href={terminalHref(s.id)}>
            Öffnen
          </a>
        ) : unknown ? null : (
          <button className="btn" onClick={() => void act("POST", `/api/sessions/${s.id}/start`)}>
            Starten
          </button>
        )}
        <button
          className="btn btn-ghost btn-icon"
          aria-expanded={open}
          aria-label={`Weitere Aktionen für ${s.name}`}
          onClick={() => setOpen((v) => !v)}
        >
          ⋯
        </button>
      </div>
      {open && (
        <div className="session-actions">
          <button
            className="btn"
            onClick={() => {
              setOpen(false);
              void act("POST", `/api/sessions/${s.id}/restart`);
            }}
          >
            Neustarten
          </button>
          {running && (
            <button
              className="btn btn-danger"
              onClick={() => {
                setOpen(false);
                void act("POST", `/api/sessions/${s.id}/stop`);
              }}
            >
              Stoppen
            </button>
          )}
          <button
            className="btn btn-danger"
            onClick={() => {
              if (confirm(`Session „${s.name}“ löschen? Der Projektordner bleibt erhalten.`)) void remove(s.id);
            }}
          >
            Löschen
          </button>
        </div>
      )}
    </li>
  );
}
