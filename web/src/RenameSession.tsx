import { FormEvent, useState } from "react";
import { useT } from "./LanguageContext";
import { Session, sessionLabel, useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

// Anzeigename einer Session ändern (nur in der App, der tmux-Name bleibt). Leer speichern setzt ihn zurück.
export function RenameSession({ session, onDone }: { session: Session; onDone: () => void }) {
  const t = useT();
  const { rename, clearError } = useSessions();
  const [value, setValue] = useState(sessionLabel(session));
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    // Ist der Text gleich dem tmux-Namen, gilt das als Zurücksetzen.
    const v = value.trim();
    const ok = await rename(session.id, v === "" || v === session.name ? null : v);
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <form className="rename-form" onSubmit={(e) => void submit(e)}>
      <label className="field">
        <span>{t("rename.label")}</span>
        <input value={value} onChange={(e) => setValue(e.target.value)} maxLength={60} autoFocus />
      </label>
      <p className="muted small">{t("rename.hint", { name: session.name })}</p>
      <div className="rename-buttons">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Ico name="check" />{t("rename.save")}
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => {
            clearError();
            onDone();
          }}
        >
          <Ico name="close" />{t("rename.cancel")}
        </button>
      </div>
    </form>
  );
}
