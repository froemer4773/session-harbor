import { useEffect, useState } from "react";
import { call, errorText } from "./api";
import { useT } from "./LanguageContext";
import { isComplete, moveItem, PaletteItem, removeItem, updateItem } from "./paletteEdit";

// Palette: eigene Texte (z. B. Installationsbefehle für Skills), die ein Klick in die Claude Code Session einfügt.
// „Bearbeiten“ legt Einträge an, ändert, löscht und sortiert sie; gespeichert wird die ganze Liste.
export function PaletteSheet({ onUse, onClose }: { onUse: (text: string, send: boolean) => void; onClose: () => void }) {
  const t = useT();
  const [items, setItems] = useState<PaletteItem[] | null>(null);
  const [draft, setDraft] = useState<PaletteItem[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await call("GET", "/api/palette");
        if (!res.ok) return alive && setError(await errorText(res));
        const body = (await res.json()) as { entries: PaletteItem[] };
        if (alive) setItems(body.entries);
      } catch {
        if (alive) setError(t("palette.loadFailed"));
      }
    })();
    return () => {
      alive = false;
    };
  }, [t]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const res = await call("PUT", "/api/palette", { entries: draft });
      if (!res.ok) return setError(await errorText(res));
      setItems(((await res.json()) as { entries: PaletteItem[] }).entries);
      setDraft(null);
    } catch {
      setError(t("palette.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const editing = draft !== null;
  const list = draft ?? items ?? [];

  return (
    <div className="clip-backdrop" role="dialog" aria-modal="true" aria-label={t("palette.title")}>
      <div className="clip-sheet glass">
        <h3>{t("palette.title")}</h3>
        <p className="muted">{t(editing ? "palette.editHint" : "palette.hint")}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {items === null && !error && <p className="muted">{t("palette.loading")}</p>}
        {items !== null && !editing && (
          <div className="palette-list">
            {list.length === 0 && <p className="muted">{t("palette.empty")}</p>}
            {list.map((e, i) => (
              <button
                key={i}
                className="btn palette-item"
                title={e.text}
                onClick={() => {
                  onUse(e.text, e.send);
                  onClose();
                }}
              >
                <span>{e.label}</span>
                {e.send && <small>{t("palette.sendsEnter")}</small>}
              </button>
            ))}
          </div>
        )}
        {editing && (
          <div className="palette-list">
            {draft.map((e, i) => (
              <div className="palette-edit glass" key={i}>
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
                  <button className="btn" disabled={i === 0} aria-label={t("palette.up")} onClick={() => setDraft(moveItem(draft, i, -1))}>↑</button>
                  <button className="btn" disabled={i === draft.length - 1} aria-label={t("palette.down")} onClick={() => setDraft(moveItem(draft, i, 1))}>↓</button>
                  <button className="btn btn-danger" onClick={() => setDraft(removeItem(draft, i))}>{t("palette.remove")}</button>
                </div>
              </div>
            ))}
            <button className="btn" disabled={draft.length >= 100} onClick={() => setDraft([...draft, { label: "", text: "", send: false }])}>
              {t("palette.add")}
            </button>
            <p className="muted">{t("palette.secretsHint")}</p>
          </div>
        )}
        <div className="clip-actions">
          {editing ? (
            <>
              <button className="btn btn-primary" disabled={busy || !draft.every(isComplete)} onClick={() => void save()}>{t("palette.save")}</button>
              <button className="btn btn-ghost" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>{t("palette.cancel")}</button>
            </>
          ) : (
            <>
              <button className="btn" disabled={items === null} onClick={() => setDraft(items ?? [])}>{t("palette.edit")}</button>
              <button className="btn btn-ghost" onClick={onClose}>{t("palette.close")}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
