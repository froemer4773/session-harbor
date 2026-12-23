import { useEffect, useState } from "react";
import { AddHost } from "./AddHost";
import { goto, hostHome } from "./router";
import { useT } from "./LanguageContext";
import { useHosts } from "./useHosts";
import { useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

// Hostliste: der Pi und die per SSH angebundenen Fremdhosts. Erreichbarkeit zeigt die Host-Seite selbst.
export function HostsScreen({ add = false, onUnauthorized }: { add?: boolean; onUnauthorized: () => void }) {
  const t = useT();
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
    const count = own.length;
    if (own.some((s) => s.status === "unbekannt")) return t(count === 1 ? "hostsScreen.unknown.one" : "hostsScreen.unknown.other", { count });
    const running = own.filter((s) => s.status === "läuft").length;
    return t(count === 1 ? "hostsScreen.counts.one" : "hostsScreen.counts.other", { count, running });
  };

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{t("hostsScreen.title")}</h1>
        {!adding && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Ico name="plus" />{t("hostsScreen.add")}
          </button>
        )}
      </header>
      {adding && <AddHost onClose={closeAdd} onUnauthorized={onUnauthorized} />}
      <section className="card glass" aria-label={t("hostsScreen.hosts")}>
        <h2>{t("hostsScreen.hosts")}</h2>
        <ul className="session-list">
          {hosts.map((h) => (
            <li key={h.id} className="session-row">
              <a className="session-pick" href={hostHome(h)}>
                <span className="session-info">
                  <span className="session-name">{h.name}</span>
                  <span className="session-meta">
                    {h.kind === "local" ? t("hostsScreen.thisPi") : t("hostsScreen.viaSsh", { target: `${h.username}@${h.address}:${h.port}` })}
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
