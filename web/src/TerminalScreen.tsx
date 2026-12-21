import { sessionStatusText } from "./SessionRow";
import { useHosts } from "./useHosts";
import { hostHref, LOCAL_HOST, terminalHref } from "./router";
import { TerminalView } from "./TerminalView";
import { useSessions } from "./useSessions";

export function TerminalScreen({ id, onUnauthorized }: { id: number | null; onUnauthorized: () => void }) {
  const { sessions, loaded } = useSessions();
  const { hosts } = useHosts();

  if (id === null) {
    return (
      <section className="card glass" aria-label="Claude Code Session öffnen">
        <h1>Claude Code Session öffnen</h1>
        <p className="muted only-desktop">Wählen Sie links eine Claude Code Session.</p>
        <div className="only-mobile">
          {sessions.length === 0 ? (
            <p className="muted">
              Noch keine Claude Code Sessions. <a href={hostHref(LOCAL_HOST.id, "neu")}>Neue Claude Code Session anlegen</a>
            </p>
          ) : (
            <ul className="session-list">
              {sessions.map((s) => (
                <li key={s.id} className="session-row">
                  <a className="session-pick" href={terminalHref(s.id)}>
                    <span className="session-info">
                      <span className="session-name">{s.name}</span>
                      {hosts.length > 1 && <span className="session-meta">{hosts.find((h) => h.id === s.hostId)?.name}</span>}
                    </span>
                    <span className={"status " + (s.status === "läuft" ? "on" : "off")}>{sessionStatusText(s)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }

  const session = sessions.find((s) => s.id === id);
  if (!loaded) return <p className="muted">lade …</p>;
  if (!session) {
    return (
      <section className="card glass">
        <h1>Claude Code Session nicht gefunden</h1>
        <p className="muted">
          Diese Claude Code Session gibt es nicht (mehr). <a href={hostHref(LOCAL_HOST.id)}>Zur Liste</a>
        </p>
      </section>
    );
  }
  return <TerminalView key={id} session={session} onUnauthorized={onUnauthorized} />;
}
