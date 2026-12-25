import { FormEvent, useCallback, useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { withReauth } from "./authConfig";
import { intlLocale, t } from "./i18n";
import { useT } from "./LanguageContext";
import { readError } from "./errors";
import { Ico } from "./BtnIcon";

type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };

const JSON_HEADERS = { "content-type": "application/json" };
const fmt = (ms: number) => new Date(ms).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "short" });

export function describeWebAuthnError(err: unknown, fallback: string): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") return t("passkeys.aborted");
  if (name === "InvalidStateError") return t("passkeys.alreadyOnDevice");
  if (name === "SecurityError") return t("passkeys.httpsOnly");
  return fallback;
}

export function Passkeys({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useT();
  const [list, setList] = useState<Passkey[] | null>(null);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/passkeys");
      if (res.status === 401) return onUnauthorized();
      if (res.ok) setList((await res.json()) as Passkey[]);
    } catch {
      setMsg(t("app.noConnection"));
    }
  }, [onUnauthorized, t]);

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
        setMsg(optRes.status === 409 ? t("passkeys.tooMany") : t("passkeys.createUnavailable"));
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
        setMsg(res.status === 409 ? t("passkeys.alreadyRegistered") : t("passkeys.rejected"));
        return;
      }
      setName("");
      setMsg(t("passkeys.added"));
      await load();
    } catch (err) {
      setMsg(describeWebAuthnError(err, t("passkeys.createFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: Passkey) {
    if (!window.confirm(t("passkeys.confirmRemove", { name: p.name }))) return;
    setMsg("");
    try {
      const res = await withReauth(
        () => fetch(`/api/auth/passkeys/${encodeURIComponent(p.id)}`, { method: "DELETE" }),
        onUnauthorized,
        setMsg,
      );
      if (!res) return;
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) {
        setMsg(res.status === 409 ? (await readError(res)).text : t("passkeys.removeFailed"));
      }
    } catch {
      setMsg(t("app.noConnection"));
    }
    await load();
  }

  return (
    <section className="card glass passkeys" aria-label={t("passkeys.title")}>
      <h2>{t("passkeys.title")}</h2>
      {list === null ? (
        <p className="muted">{t("boot.loading")}</p>
      ) : list.length === 0 ? (
        <p className="muted">{t("passkeys.empty")}</p>
      ) : (
        <ul className="plain-list">
          {list.map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong>
              {t("passkeys.created", { date: fmt(p.createdAt) })}
              {p.lastUsedAt ? t("passkeys.lastUsed", { date: fmt(p.lastUsedAt) }) : t("passkeys.neverUsed")}{" "}
              <button className="btn btn-danger" onClick={() => void remove(p)}>
                <Ico name="trash" />{t("passkeys.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline-form" onSubmit={add}>
        <label className="field">
          <span>{t("passkeys.nameOptional")}</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={64}
            placeholder={t("passkeys.namePlaceholder")}
          />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Ico name="fingerprint" />{t("passkeys.add")}
        </button>
      </form>
      {msg && <p role="status">{msg}</p>}
    </section>
  );
}
