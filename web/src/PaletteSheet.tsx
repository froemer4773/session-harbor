import { useEffect, useState } from "react";
import { useT } from "./LanguageContext";
import { Sheet } from "./Sheet";
import { loadPalette } from "./paletteApi";
import type { PaletteItem } from "./paletteEdit";
import { Ico } from "./BtnIcon";

// Auswahl der Palette in der Session: ein Klick fügt den Text ein. Gepflegt wird die Palette in den Einstellungen.
export function PaletteSheet({ onUse, onClose }: { onUse: (text: string, send: boolean) => void; onClose: () => void }) {
  const t = useT();
  const [items, setItems] = useState<PaletteItem[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void loadPalette(t("palette.loadFailed")).then((r) => {
      if (!alive) return;
      if (r.ok) setItems(r.items);
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [t]);

  return (
    <Sheet label={t("palette.title")}>
        <h3>{t("palette.title")}</h3>
        <p className="muted">{t("palette.hint")}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {items === null && !error && <p className="muted">{t("palette.loading")}</p>}
        {items !== null && (
          <div className="palette-list">
            {items.length === 0 && <p className="muted">{t("palette.empty")}</p>}
            {items.map((e, i) => (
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
        <div className="clip-actions">
          <a className="btn" href="#/einstellungen"><Ico name="sliders" />{t("palette.manage")}</a>
          <button className="btn btn-ghost" onClick={onClose}><Ico name="close" />{t("palette.close")}</button>
        </div>
    </Sheet>
  );
}
