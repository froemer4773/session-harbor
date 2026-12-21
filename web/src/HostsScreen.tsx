import { useEffect, useState } from "react";
import { AddHost } from "./AddHost";
import { goto, hostHome } from "./router";
import { useHosts } from "./useHosts";
import { useSessions } from "./useSessions";

// Hostliste: der Pi und die per SSH angebundenen Fremdhosts. Erreichbarkeit zeigt die Host-Seite selbst.
export function HostsScreen({ add = false, onUnauthorized }: { add?: boolean; onUnauthorized: () => void }) {
  const { hosts } = useHosts();
  const { sessions, loaded } = useSessions();
  const [adding, setAdding] = useState(add);
  // „+“ in der Seitenleiste führt zu #/hosts/neu und öffnet das Formular.
  useEffect(() => {
    if (add) setAdding(true);
  }, [add]);
  const closeAdd = () => {
    setAdding(false);
    if (add) goto("#/hosts");
  };
  const counts = (hostId: string) => {
    const own = sessions.filter((s) => s.hostId === hostId);
    if (own.some((s) => s.status === "unbekannt")) return `${own.length} Claude Code Sessions, Host antwortet nicht`;
    return `${own.length} Claude Code Sessions, ${own.filter((s) => s.status === "läuft").length} laufen`;
  };

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Dashboard</h1>
        {!adding && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            + Host hinzufügen
          </button>
        )}
      </header>
      {adding && <AddHost onClose={closeAdd} onUnauthorized={onUnauthorized} />}
      <section className="card glass" aria-label="Hosts">
        <h2>Hosts</h2>
        <ul className="session-list">
          {hosts.map((h) => (
            <li key={h.id} className="session-row">
              <a className="session-pick" href={hostHome(h)}>
                <span className="session-info">
                  <span className="session-name">{h.name}</span>
                  <span className="session-meta">
                    {h.kind === "local" ? "Dieser Pi" : `${h.username}@${h.address}:${h.port} · per SSH`}
                    {loaded && ` · ${counts(h.id)}`}
                  </span>
                </span>
                <span className="muted">›</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
