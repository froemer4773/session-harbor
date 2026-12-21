import { useState } from "react";
import { NewSessionForm } from "./NewSessionForm";
import { SessionRow } from "./SessionRow";
import { hostHref } from "./router";
import { useSessions } from "./useSessions";

// Reiter „Claude Code Sessions“ eines Hosts: Liste mit Suche, am Desktop daneben das Formular.
export function HostSessions({ hostId, focusForm }: { hostId: string; focusForm: boolean }) {
  const { sessions: all, loaded } = useSessions();
  const sessions = all.filter((s) => s.hostId === hostId);
  const [query, setQuery] = useState("");

  const running = sessions.filter((s) => s.status === "läuft").length;
  const autostart = sessions.filter((s) => s.autostart).length;
  const q = query.trim().toLowerCase();
  const shown = q ? sessions.filter((s) => s.name.toLowerCase().includes(q)) : sessions;

  return (
    <div className="dash-main">
      <section className="card glass list-card" aria-label="Claude Code Sessions">
        <div className="card-head">
          <div>
            <h2>Claude Code Sessions</h2>
            {loaded && (
              <p className="muted small">
                {sessions.length} gesamt · <span className="accent-text">{running} laufen</span> · {autostart} mit
                Autostart
              </p>
            )}
          </div>
          <label className="search only-desktop">
            <span className="sr-only">Claude Code Session suchen</span>
            <input
              type="search"
              placeholder="Suchen"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <a className="btn btn-primary only-mobile" href={hostHref(hostId, "neu")}>
            + Neu
          </a>
        </div>
        {!loaded ? (
          <p className="muted">lade …</p>
        ) : sessions.length === 0 ? (
          <p className="muted">
            Noch keine Claude Code Sessions. <a href={hostHref(hostId, "neu")}>Neue Claude Code Session anlegen</a>
          </p>
        ) : shown.length === 0 ? (
          <p className="muted">Keine Claude Code Session passt zu „{query}“.</p>
        ) : (
          <ul className="session-list">
            {shown.map((s) => (
              <SessionRow key={s.id} s={s} />
            ))}
          </ul>
        )}
      </section>
      <section className="card glass form-card only-desktop" aria-label="Neue Claude Code Session">
        <h2>Neue Claude Code Session</h2>
        <NewSessionForm hostId={hostId} autoFocus={focusForm} />
      </section>
    </div>
  );
}
