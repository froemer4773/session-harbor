import { useRef, useState } from "react";
import { useT } from "./LanguageContext";

// Blatt für Zwischenablage am Handy. Modus „copy“: zeigt den Terminaltext zum Markieren und Kopieren.
// Modus „paste“: Eingabefeld zum Einfügen (lange tippen), „Senden“ gibt den Text ans Terminal.
export function ClipboardSheet({
  mode,
  text,
  onSend,
  onClose,
}: {
  mode: "copy" | "paste";
  text: string;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const area = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(text);
  const [note, setNote] = useState("");

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(area.current?.value ?? value);
      setNote(t("clipboard.copied"));
    } catch {
      area.current?.select();
      setNote(t("clipboard.copyManual"));
    }
  }

  async function readClipboard() {
    try {
      setValue(await navigator.clipboard.readText());
      setNote("");
    } catch {
      area.current?.focus();
      setNote(t("clipboard.pasteManual"));
    }
  }

  return (
    <div className="clip-backdrop" role="dialog" aria-modal="true" aria-label={t(mode === "copy" ? "clipboard.copyTitle" : "clipboard.pasteTitle")}>
      <div className="clip-sheet glass">
        <h3>{t(mode === "copy" ? "clipboard.copyTitle" : "clipboard.pasteTitle")}</h3>
        <p className="muted">{t(mode === "copy" ? "clipboard.copyHint" : "clipboard.pasteHint")}</p>
        <textarea
          ref={area}
          className="clip-area"
          value={value}
          readOnly={mode === "copy"}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {note && <p className="muted" role="status">{note}</p>}
        <div className="clip-actions">
          {mode === "copy" ? (
            <button className="btn btn-primary" onClick={copyAll}>{t("clipboard.copyAll")}</button>
          ) : (
            <>
              <button className="btn" onClick={readClipboard}>{t("clipboard.read")}</button>
              <button
                className="btn btn-primary"
                disabled={value === ""}
                onClick={() => {
                  onSend(value);
                  onClose();
                }}
              >
                {t("clipboard.send")}
              </button>
            </>
          )}
          <button className="btn btn-ghost" onClick={onClose}>{t("clipboard.close")}</button>
        </div>
      </div>
    </div>
  );
}
