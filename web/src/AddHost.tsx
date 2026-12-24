import { FormEvent, useState } from "react";
import { call, errorText } from "./api";
import { withReauth } from "./authConfig";
import { useT } from "./LanguageContext";
import { goto, hostHref } from "./router";
import { SshKeyHint } from "./SshKeyHint";
import { useHosts } from "./useHosts";
import { Ico } from "./BtnIcon";

interface ScanKey {
  type: string;
  fingerprint: string;
}

/** Vorbelegung der Angaben (z. B. aus dem Reiter „Docker“ für einen Container mit SSH). Den Fingerabdruck vergleicht und bestätigt weiterhin die Person. */
export interface AddHostPrefill {
  name?: string;
  address?: string;
  port?: number;
  username?: string;
}

// Neuen Host anlegen: Angaben → Fingerabdruck abrufen → mit dem Host vergleichen und bestätigen → speichern.
export function AddHost({ onClose, onUnauthorized, prefill }: { onClose: () => void; onUnauthorized: () => void; prefill?: AddHostPrefill }) {
  const t = useT();
  const { reload } = useHosts();
  const [name, setName] = useState(prefill?.name ?? "");
  const [address, setAddress] = useState(prefill?.address ?? "");
  const [port, setPort] = useState(String(prefill?.port ?? 22));
  const [username, setUsername] = useState(prefill?.username ?? "pi");
  const [keys, setKeys] = useState<ScanKey[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const portNum = Number(port);
  // Beim Ändern einer Angabe gilt der abgerufene Fingerabdruck nicht mehr.
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setKeys(null);
    setMsg("");
  };
  const shown = keys?.find((k) => k.type === "ssh-ed25519") ?? keys?.[0];

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setMsg("");
    try {
      await fn();
    } catch {
      setMsg(t("addHost.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  const scan = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      const res = await withReauth(() => call("POST", "/api/hosts/scan", { address: address.trim(), port: portNum }), onUnauthorized, setMsg);
      if (!res) return;
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      setKeys(((await res.json()) as { keys: ScanKey[] }).keys);
    });
  };

  const save = () =>
    void guarded(async () => {
      if (!shown) return;
      const payload = { name: name.trim(), address: address.trim(), port: portNum, username: username.trim(), fingerprint: shown.fingerprint };
      // Host anlegen verlangt eine frische Bestätigung (Passkey), danach wird der Versuch wiederholt.
      const res = await withReauth(() => call("POST", "/api/hosts", payload), onUnauthorized, setMsg);
      if (!res) return;
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      const { id } = (await res.json()) as { id: string };
      await reload();
      onClose();
      goto(hostHref(id, "details"));
    });

  return (
    <section className="card glass" aria-label={t("addHost.title")}>
      <h2>{t("addHost.title")}</h2>
      <form className="new-form" onSubmit={scan}>
        <label className="field">
          <span>{t("addHost.name")}</span>
          <input value={name} onChange={edit(setName)} maxLength={40} required placeholder={t("addHost.namePlaceholder")} />
        </label>
        <label className="field">
          <span>{t("addHost.address")}</span>
          <input value={address} onChange={edit(setAddress)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="192.168.1.20" />
        </label>
        <div className="inline-form">
          <label className="field">
            <span>{t("addHost.port")}</span>
            <input value={port} onChange={edit(setPort)} inputMode="numeric" required />
          </label>
          <label className="field">
            <span>{t("addHost.sshUser")}</span>
            <input value={username} onChange={edit(setUsername)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </label>
        </div>
        <div className="inline-form">
          <button className="btn" type="submit" disabled={busy}>
            <Ico name="fingerprint" />{t("addHost.getFingerprint")}
          </button>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            <Ico name="close" />{t("addHost.cancel")}
          </button>
        </div>
      </form>
      {msg && <p role="alert">{msg}</p>}
      {shown && (
        <div className="fp">
          <p>{t("addHost.fingerprintOf", { type: shown.type })}</p>
          <code className="fp-value">{shown.fingerprint}</code>
          <p className="muted small">
            {t("addHost.compareBefore")} <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>.{" "}
            {t("addHost.compareAfter")}
          </p>
          <SshKeyHint username={username} />
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            <Ico name="check" />{t("addHost.confirm")}
          </button>
        </div>
      )}
    </section>
  );
}
