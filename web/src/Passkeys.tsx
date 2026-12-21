import { FormEvent, useCallback, useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { withReauth } from "./authConfig";

type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };

const JSON_HEADERS = { "content-type": "application/json" };
const fmt = (ms: number) => new Date(ms).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });

export function describeWebAuthnError(err: unknown, fallback: string): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") return "Abgebrochen oder Zeit abgelaufen.";
  if (name === "InvalidStateError") return "Auf diesem Gerät ist schon ein Passkey für diese Seite angelegt.";
  if (name === "SecurityError") return "Passkeys funktionieren nur über die echte HTTPS-Adresse.";
  return fallback;
}

export function Passkeys({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [list, setList] = useState<Passkey[] | null>(null);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/auth/passkeys");
    if (res.status === 401) return onUnauthorized();
    if (res.ok) setList((await res.json()) as Passkey[]);
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    setMsg("");
    setBusy(true);
    try {
      const optRes = await withReauth(
        () => fetch("/api/auth/passkey/register/options", { method: "POST", headers: JSON_HEADERS, body: "{}" }),
        onUnauthorized,
        setMsg,
      );
      if (!optRes) return;
      if (optRes.status === 401) return onUnauthorized();
      if (!optRes.ok) {
        setMsg(optRes.status === 409 ? "Es sind schon zu viele Passkeys angelegt." : "Anlegen nicht möglich.");
        return;
      }
      const { challengeId, options } = (await optRes.json()) as { challengeId: string; options: never };
      const response = await startRegistration({ optionsJSON: options });
      const res = await fetch("/api/auth/passkey/register/verify", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ challengeId, response, ...(name.trim() ? { name: name.trim() } : {}) }),
      });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) {
        setMsg(res.status === 409 ? "Dieser Passkey ist schon registriert." : "Der Passkey wurde nicht akzeptiert.");
        return;
      }
      setName("");
      setMsg("Passkey hinzugefügt.");
      await load();
    } catch (err) {
      setMsg(describeWebAuthnError(err, "Der Passkey konnte nicht angelegt werden."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: Passkey) {
    if (!window.confirm(`Passkey „${p.name}“ entfernen?`)) return;
    setMsg("");
    const res = await withReauth(
      () => fetch(`/api/auth/passkeys/${encodeURIComponent(p.id)}`, { method: "DELETE" }),
      onUnauthorized,
      setMsg,
    );
    if (!res) return;
    if (res.status === 401) return onUnauthorized();
    if (!res.ok) {
      const text = await res.json().then((j: { error?: string }) => j.error, () => undefined);
      setMsg(res.status === 409 && text ? text : "Entfernen nicht möglich.");
    }
    await load();
  }

  return (
    <section className="card glass passkeys" aria-label="Passkeys">
      <h2>Passkeys</h2>
      {list === null ? (
        <p className="muted">lade …</p>
      ) : list.length === 0 ? (
        <p className="muted">Noch kein Passkey angelegt. Mit einem Passkey melden Sie sich per Fingerabdruck, Gesicht oder Geräte-PIN an.</p>
      ) : (
        <ul className="plain-list">
          {list.map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong> – angelegt {fmt(p.createdAt)}
              {p.lastUsedAt ? `, zuletzt benutzt ${fmt(p.lastUsedAt)}` : ", noch nicht benutzt"}{" "}
              <button className="btn btn-danger" onClick={() => void remove(p)}>
                Entfernen
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline-form" onSubmit={add}>
        <label className="field">
          <span>Name (optional)</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={64}
            placeholder="z. B. Handy"
          />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Passkey hinzufügen
        </button>
      </form>
      {msg && <p role="status">{msg}</p>}
    </section>
  );
}
