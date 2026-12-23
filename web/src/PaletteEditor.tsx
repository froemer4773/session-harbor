import { useEffect, useState } from "react";
import { useT } from "./LanguageContext";
import { loadPalette, savePalette } from "./paletteApi";
import { isComplete, moveItem, PaletteItem, removeItem, updateItem } from "./paletteEdit";
import { Ico } from "./BtnIcon";

// Palette pflegen (Einstellungen): Einträge anlegen, ändern, sortieren, löschen. Gespeichert wird die ganze Liste.
export function PaletteEditor() {
  const t = useT();
  const [saved, setSaved] = useState<PaletteItem[] | null>(null);
  const [draft, setDraft] = useState<PaletteItem[]>([]);
  const [msg, setMsg] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadPalette(t("palette.loadFailed")).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setSaved(r.items);
        setDraft(r.items);
      } else {
        setMsg(r.message);
        setIsError(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [t]);

  const complete = draft.every(isComplete);
  const changed = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);

  async function save() {
    setBusy(true);
    setMsg("");
    const r = await savePalette(draft, t("palette.saveFailed"));
    setBusy(false);
    if (r.ok) {
      setSaved(r.items);
      setDraft(r.items);
      setIsError(false);
      setMsg(t("palette.saved"));
    } else {
      setIsError(true);
      setMsg(r.message);
    }
  }

  return (
    <section className="card glass" aria-label={t("palette.title")}>
      <h2>{t("palette.title")}</h2>
      <p className="muted">{t("palette.settingsText")}</p>
      {saved === null && !msg && <p className="muted">{t("palette.loading")}</p>}
      {saved !== null && (
        <div className="palette-list">
          <div className="clip-actions">
            <button className="btn btn-primary" disabled={busy || !changed || !complete} onClick={() => void save()}>
              <Ico name="check" />{t("palette.save")}
            </button>
            <button className="btn btn-ghost" disabled={busy || !changed} onClick={() => { setDraft(saved); setMsg(""); }}>
              <Ico name="undo" />{t("palette.discard")}
            </button>
          </div>
          {changed && !complete && <p className="muted small">{t("palette.incomplete")}</p>}
          {draft.length === 0 && <p className="muted">{t("palette.emptySettings")}</p>}
          {draft.map((e, i) => (
            <div className="palette-edit" key={i}>
              <input
                value={e.label}
                maxLength={60}
                placeholder={t("palette.label")}
                aria-label={t("palette.label")}
                onChange={(ev) => setDraft(updateItem(draft, i, { label: ev.target.value }))}
              />
              <textarea
                value={e.text}
                maxLength={2000}
                placeholder={t("palette.text")}
                aria-label={t("palette.text")}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(ev) => setDraft(updateItem(draft, i, { text: ev.target.value }))}
              />
              <label className="palette-check">
                <input type="checkbox" checked={e.send} onChange={(ev) => setDraft(updateItem(draft, i, { send: ev.target.checked }))} />
                {t("palette.sendEnter")}
              </label>
              <div className="clip-actions">
                <button className="btn" disabled={i === 0} aria-label={t("palette.up")} onClick={() => setDraft(moveItem(draft, i, -1))}><Ico name="up" /></button>
                <button className="btn" disabled={i === draft.length - 1} aria-label={t("palette.down")} onClick={() => setDraft(moveItem(draft, i, 1))}><Ico name="down" /></button>
                <button className="btn btn-danger" onClick={() => setDraft(removeItem(draft, i))}><Ico name="trash" />{t("palette.remove")}</button>
              </div>
            </div>
          ))}
          <button className="btn" disabled={draft.length >= 100} onClick={() => setDraft([...draft, { label: "", text: "", send: false }])}>
            <Ico name="plus" />{t("palette.add")}
          </button>
          <p className="muted">{t("palette.secretsHint")}</p>
        </div>
      )}
      {msg && <p role={isError ? "alert" : "status"} className={isError ? "form-error" : "muted"}>{msg}</p>}
    </section>
  );
}
