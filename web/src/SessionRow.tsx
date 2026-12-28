import { useState } from "react";
import { Session, sessionLabel, useSessions } from "./useSessions";
import { RenameSession } from "./RenameSession";
import { Files, sessionSource } from "./Files";
import { filesAvailable } from "./filesModel";
import { terminalHref } from "./router";
import { t } from "./i18n";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";

// Die Statuswerte `läuft`/`beendet`/`unbekannt` kommen so vom Server; angezeigt wird der übersetzte Text.
// Achtung: Die Hilfsfunktion nutzt das globale `t` ohne Hook. Aufrufer müssen in einer Komponente stehen,
// die per `useT()` die Sprache abonniert, sonst wird bei einem Sprachwechsel nicht neu gezeichnet.
export const statusText = (running: boolean) => (running ? t("sessionRow.running") : t("sessionRow.stopped"));

// Für Sessions auf einem Host, der gerade nicht antwortet. Gleiche Regel wie bei `statusText`: Aufrufer brauchen `useT()`.
export const sessionStatusText = (s: { status: string }) => (s.status === "unbekannt" ? t("sessionRow.unknown") : statusText(s.status === "läuft"));

export function SessionRow({ s }: { s: Session }) {
  const t = useT();
  const { act, remove } = useSessions();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const files = filesAvailable(s);
  const running = s.status === "läuft";
  const unknown = s.status === "unbekannt";
  const flags = [s.autostart && t("sessionRow.autostart"), s.resume && t("sessionRow.resume")].filter(Boolean).join(" · ");

  return (
    <li className={"session-row" + (running ? "" : " is-stopped")}>
      <div className="session-main">
        <div className="session-info">
          <div className="session-name">{sessionLabel(s)}</div>
          <div className="session-meta">
            {s.displayName && `${s.name} · `}
            {s.folder}
            {flags && ` · ${flags}`}
          </div>
        </div>
        <span className={"status " + (running ? "on" : "off")}>{sessionStatusText(s)}</span>
        {running ? (
          <a className="btn btn-primary" href={terminalHref(s.id)}>
            <Ico name="open" />
            {t("sessionRow.open")}
          </a>
        ) : unknown ? null : (
          <button className="btn" onClick={() => void act("POST", `/api/sessions/${s.id}/start`)}>
            <Ico name="play" />
            {t("sessionRow.start")}
          </button>
        )}
        <button
          className="btn"
          disabled={!files.ok}
          title={files.ok ? undefined : t(files.reason)}
          aria-label={t("files.openAria", { name: sessionLabel(s) })}
          onClick={() => setShowFiles(true)}
        >
          <Ico name="files" />
          <span className="btn-label">{t("files.open")}</span>
        </button>
        <button
          className="btn btn-ghost btn-icon"
          aria-expanded={open}
          aria-label={t("sessionRow.moreActions", { name: sessionLabel(s) })}
          onClick={() => setOpen((v) => !v)}
        >
          <Ico name="more" />
        </button>
      </div>
      {showFiles && <Files source={sessionSource(s, t)} onClose={() => setShowFiles(false)} />}
      {open && renaming && (
        <RenameSession
          session={s}
          onDone={() => {
            setRenaming(false);
            setOpen(false);
          }}
        />
      )}
      {open && !renaming && (
        <div className="session-actions">
          <button className="btn" onClick={() => setRenaming(true)}>
            <Ico name="rename" />
            {t("sessionRow.rename")}
          </button>
          <button
            className="btn"
            onClick={() => {
              setOpen(false);
              void act("POST", `/api/sessions/${s.id}/restart`);
            }}
          >
            <Ico name="restart" />
            {t("sessionRow.restart")}
          </button>
          {running && (
            <button
              className="btn btn-danger"
              onClick={() => {
                setOpen(false);
                void act("POST", `/api/sessions/${s.id}/stop`);
              }}
            >
              <Ico name="stop" />
              {t("sessionRow.stop")}
            </button>
          )}
          <button
            className="btn btn-danger"
            onClick={() => {
              if (confirm(t("sessionRow.confirmDelete", { name: sessionLabel(s) }))) void remove(s.id);
            }}
          >
            <Ico name="trash" />
            {t("sessionRow.delete")}
          </button>
        </div>
      )}
    </li>
  );
}
