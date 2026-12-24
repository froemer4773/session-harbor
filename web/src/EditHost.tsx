import { FormEvent, useState } from "react";
import { call, errorText } from "./api";
import { withReauth } from "./authConfig";
import { useT } from "./LanguageContext";
import { SshKeyHint } from "./SshKeyHint";
import { HostEntry, useHosts } from "./useHosts";
import { Ico } from "./BtnIcon";

interface ScanKey {
  type: string;
  fingerprint: string;
}

const DEFAULT_PROJECTS = "~/tmux_projects";
const DEFAULT_CLAUDE = "~/.local/bin/claude";

// Karte „Einstellungen“: für jeden Host gleich aufgebaut (Name, Verbindung, Projektordner, Claude-Pfad), egal ob der Host
// lokal ist oder per SSH angebunden. Nur die Verbindung unterscheidet sich im Text.
export function HostConnection({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  if (editing) return <EditHost host={host} onClose={() => setEditing(false)} onUnauthorized={onUnauthorized} />;
  const local = host.kind === "local";
  return (
    <section className="card glass" aria-label={t("editHost.aria")}>
      <h2>{t("editHost.title")}</h2>
      <ul className="plain-list">
        <li>
          <strong>{t("editHost.name")}</strong> {host.name}
        </li>
        <li>
          <strong>{t("editHost.connection")}</strong> {local ? t("editHost.connLocal") : `SSH, ${host.username}@${host.address}:${host.port}`}
        </li>
        <li>
          <strong>{t("editHost.projectsDir")}</strong> {host.projectsDir ?? DEFAULT_PROJECTS}
        </li>
        <li>
          <strong>{t("editHost.claudePath")}</strong> {host.claudePath ?? DEFAULT_CLAUDE}
        </li>
      </ul>
      <div>
        <button className="btn" onClick={() => setEditing(true)}>
          <Ico name="rename" />{t("editHost.edit")}
        </button>
      </div>
    </section>
  );
}

// Host ändern: Name, Adresse, Port, Benutzer, Projektordner, Claude-Pfad. Ändern sich Adresse oder Port, gilt der
// gemerkte Fingerabdruck nicht mehr: dann wird er neu abgerufen, mit dem Host verglichen und bestätigt.
function EditHost({ host, onClose, onUnauthorized }: { host: HostEntry; onClose: () => void; onUnauthorized: () => void }) {
  const t = useT();
  const { reload } = useHosts();
  const local = host.kind === "local";
  const [name, setName] = useState(host.name);
  const [address, setAddress] = useState(host.address ?? "");
  const [port, setPort] = useState(String(host.port ?? 22));
  const [username, setUsername] = useState(host.username ?? "pi");
  const [projectsDir, setProjectsDir] = useState(host.projectsDir ?? DEFAULT_PROJECTS);
  const [claudePath, setClaudePath] = useState(host.claudePath ?? DEFAULT_CLAUDE);
  const [keys, setKeys] = useState<ScanKey[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const portNum = Number(port);
  const addressChanged = !local && (address.trim() !== host.address || portNum !== host.port);
  const userChanged = !local && username.trim() !== host.username;
  const shown = keys?.find((k) => k.type === "ssh-ed25519") ?? keys?.[0];

  const field = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setKeys(null);
    setMsg("");
  };

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setMsg("");
    try {
      await fn();
    } catch {
      setMsg(t("editHost.noConnection"));
    } finally {
      setBusy(false);
    }
  }

  const body = (fingerprint?: string) => ({
    name: name.trim(),
    // Auf dem Host, auf dem die App läuft, gibt es keine Adresse, keinen Port und keinen SSH-Benutzer.
    ...(local ? {} : { address: address.trim(), port: portNum, username: username.trim() }),
    projectsDir: projectsDir.trim(),
    claudePath: claudePath.trim(),
    ...(fingerprint ? { fingerprint } : {}),
  });

  async function save(fingerprint?: string) {
    // Änderungen am Host verlangen eine frische Bestätigung (Passkey), danach wird der Versuch wiederholt.
    const res = await withReauth(() => call("PATCH", `/api/hosts/${encodeURIComponent(host.id)}`, body(fingerprint)), onUnauthorized, setMsg);
    if (!res) return;
    if (res.status === 401) return onUnauthorized();
    if (!res.ok) return setMsg(await errorText(res));
    await reload();
    onClose();
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      if (!addressChanged) return save();
      // Neue Adresse oder neuer Port: erst den Fingerabdruck abrufen und zum Vergleichen zeigen.
      const res = await withReauth(() => call("POST", "/api/hosts/scan", { address: address.trim(), port: portNum }), onUnauthorized, setMsg);
      if (!res) return;
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      setKeys(((await res.json()) as { keys: ScanKey[] }).keys);
    });
  };

  return (
    <section className="card glass" aria-label={t("editHost.formAria")}>
      <h2>{t("editHost.formTitle")}</h2>
      <form className="new-form" onSubmit={submit}>
        <label className="field">
          <span>{t("editHost.fieldName")}</span>
          <input value={name} onChange={field(setName)} maxLength={40} required />
        </label>
        {!local && (
          <>
            <label className="field">
              <span>{t("editHost.address")}</span>
              <input value={address} onChange={field(setAddress)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <div className="inline-form">
              <label className="field">
                <span>{t("editHost.port")}</span>
                <input value={port} onChange={field(setPort)} inputMode="numeric" required />
              </label>
              <label className="field">
                <span>{t("editHost.sshUser")}</span>
                <input value={username} onChange={field(setUsername)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              </label>
            </div>
          </>
        )}
        <label className="field">
          <span>{t("editHost.fieldProjectsDir")}</span>
          <input value={projectsDir} onChange={field(setProjectsDir)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </label>
        <label className="field">
          <span>{t("editHost.fieldClaudePath")}</span>
          <input value={claudePath} onChange={field(setClaudePath)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </label>
        <p className="muted small">
          {t("editHost.pathsBefore")} <code>~/</code> {t("editHost.pathsAfter")}
          {local && (
            <>
              {" "}
              {t("editHost.localBefore")}
              <code>~/.config/session-harbor.env</code>
              {t("editHost.localAfter")}
            </>
          )}
        </p>
        {userChanged && (
          <>
            <p className="muted small">
              {t("editHost.userBefore")} <code>~/</code> {t("editHost.userAfter")}
            </p>
            <SshKeyHint username={username} />
          </>
        )}
        {!shown && (
          <div className="inline-form">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Ico name={addressChanged ? "fingerprint" : "check"} />
              {addressChanged ? t("editHost.getFingerprint") : t("editHost.save")}
            </button>
            <button className="btn btn-ghost" type="button" onClick={onClose}>
              <Ico name="close" />{t("editHost.cancel")}
            </button>
          </div>
        )}
      </form>
      {msg && <p role="alert">{msg}</p>}
      {shown && (
        <div className="fp">
          <p>{t("editHost.fingerprintNew", { type: shown.type })}</p>
          <code className="fp-value">{shown.fingerprint}</code>
          <p className="muted small">
            {t("editHost.compareBefore")} <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>.{" "}
            {t("editHost.compareAfter")}
          </p>
          <div className="inline-form">
            <button className="btn btn-primary" onClick={() => void guarded(() => save(shown.fingerprint))} disabled={busy}>
              <Ico name="check" />{t("editHost.confirm")}
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => setKeys(null)} disabled={busy}>
              <Ico name="back" />{t("editHost.back")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
