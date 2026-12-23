import { ChangeEvent, useState } from "react";
import { codeText } from "./errors";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";

const MAX_FILE_BYTES = 1024 * 1024;

type ImportResult = { created: number; skipped: { name: string; reason: string; code?: string }[] };

export function Backup({ hostId, onUnauthorized }: { hostId: string; onUnauthorized: () => void }) {
  const t = useT();
  const [msg, setMsg] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function importFile(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    input.value = ""; // dieselbe Datei später erneut wählbar
    if (!file) return;
    setMsg("");
    setResult(null);

    if (file.size > MAX_FILE_BYTES) {
      setMsg(t("backup.tooLarge"));
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      setMsg(t("backup.notJson"));
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/config/import?host=${encodeURIComponent(hostId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.status === 401) return onUnauthorized();
      if (res.status === 400) {
        setMsg(t("backup.invalid"));
        return;
      }
      if (!res.ok) {
        setMsg(t("backup.failed"));
        return;
      }
      setResult((await res.json()) as ImportResult);
    } catch {
      setMsg(t("backup.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card glass backup" aria-label={t("backup.title")}>
      <h2>{t("backup.title")}</h2>
      <p className="muted">
        {t("backup.intro")}
      </p>
      <p>
        <a className="btn" href={`/api/config/export?host=${encodeURIComponent(hostId)}`} download>
          <Ico name="download" />{t("backup.download")}
        </a>
      </p>
      <p>
        <label className="field">
          <span>{t("backup.import")}</span>
          <input className="input" type="file" accept="application/json,.json" onChange={(e) => void importFile(e)} disabled={busy} />
        </label>
      </p>
      <p className="muted small">{t("backup.note")}</p>
      {msg && <p role="alert">{msg}</p>}
      {result && (
        <div role="status">
          <p>
            {t(result.created === 1 ? "backup.created.one" : "backup.created.other", { count: result.created })}
            {result.skipped.length > 0 ? t("backup.skippedSuffix", { count: result.skipped.length }) : ""}.
          </p>
          {result.skipped.length > 0 && (
            <ul className="plain-list">
              {result.skipped.map((s, i) => (
                <li key={i}>
                  <strong>{s.name}</strong>: {codeText(s.code, s.reason)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
