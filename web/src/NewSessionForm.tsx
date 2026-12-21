import { FormEvent, useState } from "react";
import { terminalHref, goto, LOCAL_HOST } from "./router";
import { useSessions } from "./useSessions";

const NAME_PATTERN = "[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}";
const NAME_HINT = "Buchstaben, Ziffern, _ und -, bis 40 Zeichen, nicht mit - beginnen";

export function NewSessionForm({ hostId = LOCAL_HOST.id, autoFocus = false }: { hostId?: string; autoFocus?: boolean }) {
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
        <span>Name</span>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          pattern={NAME_PATTERN}
          title={NAME_HINT}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={autoFocus}
          required
        />
      </label>
      <label className="field">
        <span>Ordner (leer = wie Name)</span>
        <input
          className="input"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          pattern={NAME_PATTERN}
          title={NAME_HINT}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
        <span>Autostart beim Start der App</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} />
        <span>Nach Reboot fortsetzen</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={existing} onChange={(e) => setExisting(e.target.checked)} />
        <span>Vorhandenes Projekt übernehmen</span>
      </label>
      {existing && (
        <p className="muted small">
          Der Ordner muss schon existieren (es wird nichts angelegt, sein Inhalt bleibt unverändert). Claude setzt gleich
          die letzte Unterhaltung in diesem Ordner fort.
        </p>
      )}
      <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
        {busy ? "Lege an …" : "Anlegen und starten"}
      </button>
    </form>
  );
}
