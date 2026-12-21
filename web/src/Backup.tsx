import { ChangeEvent, useState } from "react";

const MAX_FILE_BYTES = 1024 * 1024;

type ImportResult = { created: number; skipped: { name: string; reason: string }[] };

export function Backup({ hostId, onUnauthorized }: { hostId: string; onUnauthorized: () => void }) {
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
      setMsg("Die Datei ist zu groß für eine Sicherung.");
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      setMsg("Die Datei ist keine gültige JSON-Datei.");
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
        setMsg("Das ist keine gültige SessionHarbor-Sicherung (Format, Namen oder Ordner stimmen nicht).");
        return;
      }
      if (!res.ok) {
        setMsg("Import nicht möglich.");
        return;
      }
      setResult((await res.json()) as ImportResult);
    } catch {
      setMsg("Import nicht möglich (keine Verbindung).");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card glass backup" aria-label="Sicherung">
      <h2>Sicherung</h2>
      <p className="muted">
        Die Sicherung enthält nur die Claude Code Sessions mit ihren Einstellungen (Name, Ordner, Autostart, Fortsetzen). Passwort,
        Passkeys und die Projektordner sind nicht enthalten.
      </p>
      <p>
        <a className="btn" href={`/api/config/export?host=${encodeURIComponent(hostId)}`} download>
          Sicherung herunterladen
        </a>
      </p>
      <p>
        <label className="field">
          <span>Sicherung einspielen</span>
          <input className="input" type="file" accept="application/json,.json" onChange={(e) => void importFile(e)} disabled={busy} />
        </label>
      </p>
      <p className="muted small">Vorhandene Claude Code Sessions werden nicht überschrieben. Eingespielte Sessions werden angelegt, aber nicht gestartet.</p>
      {msg && <p role="alert">{msg}</p>}
      {result && (
        <div role="status">
          <p>
            {result.created} {result.created === 1 ? "Claude Code Session angelegt" : "Claude Code Sessions angelegt"}
            {result.skipped.length > 0 ? `, ${result.skipped.length} übersprungen` : ""}.
          </p>
          {result.skipped.length > 0 && (
            <ul className="plain-list">
              {result.skipped.map((s, i) => (
                <li key={i}>
                  <strong>{s.name}</strong>: {s.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
