import { FormEvent, useState } from "react";
import { call, errorText } from "./api";
import { withReauth } from "./authConfig";
import { goto, hostHref } from "./router";
import { SshKeyHint } from "./SshKeyHint";
import { useHosts } from "./useHosts";

interface ScanKey {
  type: string;
  fingerprint: string;
}

// Neuen Host anlegen: Angaben → Fingerabdruck abrufen → mit dem Host vergleichen und bestätigen → speichern.
export function AddHost({ onClose, onUnauthorized }: { onClose: () => void; onUnauthorized: () => void }) {
  const { reload } = useHosts();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("pi");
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
      setMsg("Keine Verbindung zum Server.");
    } finally {
      setBusy(false);
    }
  }

  const scan = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      const res = await call("POST", "/api/hosts/scan", { address: address.trim(), port: portNum });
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
    <section className="card glass" aria-label="Host hinzufügen">
      <h2>Host hinzufügen</h2>
      <form className="new-form" onSubmit={scan}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={edit(setName)} maxLength={40} required placeholder="z. B. Docker" />
        </label>
        <label className="field">
          <span>Adresse (IP oder DNS-Name)</span>
          <input value={address} onChange={edit(setAddress)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="192.168.1.20" />
        </label>
        <div className="inline-form">
          <label className="field">
            <span>Port</span>
            <input value={port} onChange={edit(setPort)} inputMode="numeric" required />
          </label>
          <label className="field">
            <span>SSH-Benutzer</span>
            <input value={username} onChange={edit(setUsername)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </label>
        </div>
        <div className="inline-form">
          <button className="btn" type="submit" disabled={busy}>
            Fingerabdruck abrufen
          </button>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            Abbrechen
          </button>
        </div>
      </form>
      {msg && <p role="alert">{msg}</p>}
      {shown && (
        <div className="fp">
          <p>
            Fingerabdruck des Hosts ({shown.type}):
          </p>
          <code className="fp-value">{shown.fingerprint}</code>
          <p className="muted small">
            Vergleiche ihn auf dem Host mit <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>. Nur wenn
            beide gleich sind, bestätigen. Danach merkt sich die App diesen Host-Schlüssel und bricht ab, falls er sich
            ändert.
          </p>
          <SshKeyHint username={username} />
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            Stimmt, Host hinzufügen
          </button>
        </div>
      )}
    </section>
  );
}
