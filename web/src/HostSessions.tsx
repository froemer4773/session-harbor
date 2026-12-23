import { useState } from "react";
import { NewSessionForm } from "./NewSessionForm";
import { SessionRow } from "./SessionRow";
import { useT } from "./LanguageContext";
import { hostHref } from "./router";
import { useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

// Reiter „Claude Code Sessions“ eines Hosts: Liste mit Suche, am Desktop daneben das Formular.
export function HostSessions({ hostId, focusForm }: { hostId: string; focusForm: boolean }) {
  const t = useT();
  const { sessions: all, loaded } = useSessions();
  const sessions = all.filter((s) => s.hostId === hostId);
  const [query, setQuery] = useState("");

  const running = sessions.filter((s) => s.status === "läuft").length;
  const autostart = sessions.filter((s) => s.autostart).length;
  const q = query.trim().toLowerCase();
  const shown = q ? sessions.filter((s) => `${s.name} ${s.displayName ?? ""}`.toLowerCase().includes(q)) : sessions;

  return (
    <div className="dash-main">
      <section className="card glass list-card" aria-label={t("hostSessions.listAria")}>
        <div className="card-head">
          <div>
            <h2>{t("hostSessions.title")}</h2>
            {loaded && (
              <p className="muted small">
                {t("hostSessions.total", { count: sessions.length })} ·{" "}
                <span className="accent-text">{t("hostSessions.running", { count: running })}</span> ·{" "}
                {t("hostSessions.autostart", { count: autostart })}
              </p>
            )}
          </div>
          <label className="search only-desktop">
            <span className="sr-only">{t("hostSessions.searchLabel")}</span>
            <input
              type="search"
              placeholder={t("hostSessions.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <a className="btn btn-primary only-mobile" href={hostHref(hostId, "neu")}>
            <Ico name="plus" />{t("hostSessions.new")}
          </a>
        </div>
        {!loaded ? (
          <p className="muted">{t("hostSessions.loading")}</p>
        ) : sessions.length === 0 ? (
          <p className="muted">
            {t("hostSessions.none")} <a href={hostHref(hostId, "neu")}>{t("hostSessions.create")}</a>
          </p>
        ) : shown.length === 0 ? (
          <p className="muted">{t("hostSessions.noMatch", { query })}</p>
        ) : (
          <ul className="session-list">
            {shown.map((s) => (
              <SessionRow key={s.id} s={s} />
            ))}
          </ul>
        )}
      </section>
      <section className="card glass form-card only-desktop" aria-label={t("hostSessions.formAria")}>
        <h2>{t("hostSessions.formTitle")}</h2>
        <NewSessionForm hostId={hostId} autoFocus={focusForm} />
      </section>
    </div>
  );
}
