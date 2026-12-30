import { useT } from "./LanguageContext";
import { sessionStatusText } from "./SessionRow";
import { useHosts } from "./useHosts";
import { hostHref, LOCAL_HOST, terminalHref } from "./router";
import { TerminalView } from "./TerminalView";
import { sessionLabel, useSessions } from "./useSessions";

export function TerminalScreen({ id, onUnauthorized }: { id: number | null; onUnauthorized: () => void }) {
  const t = useT();
  const { sessions, loaded } = useSessions();
  const { hosts } = useHosts();

  if (id === null) {
    return (
      <section className="card glass" aria-label={t("terminalScreen.title")}>
        <h1>{t("terminalScreen.title")}</h1>
        <p className="muted only-desktop">{t("terminalScreen.pickLeft")}</p>
        <div className="only-mobile">
          {sessions.length === 0 ? (
            <p className="muted">
              {t("terminalScreen.noSessions")} <a href={hosts.find((h) => h.id === LOCAL_HOST.id)?.localSessions === false ? "#/hosts" : hostHref(LOCAL_HOST.id, "neu")}>{t("terminalScreen.createNew")}</a>
            </p>
          ) : (
            <ul className="session-list">
              {sessions.map((s) => (
                <li key={s.id} className="session-row">
                  <a className="session-pick" href={terminalHref(s.id)}>
                    <span className="session-info">
                      <span className="session-name">{sessionLabel(s)}</span>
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
  if (!loaded) return <p className="muted">{t("terminalScreen.loading")}</p>;
  if (!session) {
    return (
      <section className="card glass">
        <h1>{t("terminalScreen.notFoundTitle")}</h1>
        <p className="muted">
          {t("terminalScreen.notFoundText")} <a href={hostHref(LOCAL_HOST.id)}>{t("terminalScreen.toList")}</a>
        </p>
      </section>
    );
  }
  return <TerminalView key={id} session={session} onUnauthorized={onUnauthorized} />;
}
