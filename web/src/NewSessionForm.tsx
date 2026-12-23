import { FormEvent, useState } from "react";
import { useT } from "./LanguageContext";
import { terminalHref, goto, LOCAL_HOST } from "./router";
import { useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

const NAME_PATTERN = "[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}";

export function NewSessionForm({ hostId = LOCAL_HOST.id, autoFocus = false }: { hostId?: string; autoFocus?: boolean }) {
  const t = useT();
  const nameHint = t("newSession.nameHint");
  const { create } = useSessions();
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [autostart, setAutostart] = useState(true);
  const [resume, setResume] = useState(true);
  // Vorhandenes Projekt übernehmen: nichts neu anlegen, Unterhaltung des Ordners gleich fortsetzen.
  const [existing, setExisting] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const created = await create({
      name,
      ...(folder ? { folder } : {}),
      autostart,
      resume,
      hostId,
      ...(existing ? { continueExisting: true, folderMustExist: true } : {}),
    });
    setBusy(false);
    if (created) {
      setName("");
      setFolder("");
      setExisting(false);
      goto(terminalHref(created.id));
    }
  }

  return (
    <form className="new-form" onSubmit={submit}>
      <label className="field">
        <span>{t("newSession.name")}</span>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          pattern={NAME_PATTERN}
          title={nameHint}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={autoFocus}
          required
        />
      </label>
      <label className="field">
        <span>{t("newSession.folder")}</span>
        <input
          className="input"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          pattern={NAME_PATTERN}
          title={nameHint}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
        <span>{t("newSession.autostart")}</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} />
        <span>{t("newSession.resume")}</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={existing} onChange={(e) => setExisting(e.target.checked)} />
        <span>{t("newSession.existing")}</span>
      </label>
      {existing && (
        <p className="muted small">
          {t("newSession.existingHint")}
        </p>
      )}
      <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
        <Ico name="plus" />
        {busy ? t("newSession.busy") : t("newSession.submit")}
      </button>
    </form>
  );
}
