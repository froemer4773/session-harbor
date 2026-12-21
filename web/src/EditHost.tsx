import { FormEvent, useState } from "react";
import { call, errorText } from "./api";
import { withReauth } from "./authConfig";
import { SshKeyHint } from "./SshKeyHint";
import { HostEntry, useHosts } from "./useHosts";

interface ScanKey {
  type: string;
  fingerprint: string;
}

const DEFAULT_PROJECTS = "~/tmux_projects";
const DEFAULT_CLAUDE = "~/.local/bin/claude";

// Karte „Einstellungen“: für jeden Host gleich aufgebaut (Name, Verbindung, Projektordner, Claude-Pfad), egal ob der Host
// lokal ist oder per SSH angebunden. Nur die Verbindung unterscheidet sich im Text.
export function HostConnection({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <EditHost host={host} onClose={() => setEditing(false)} onUnauthorized={onUnauthorized} />;
  const local = host.kind === "local";
  return (
    <section className="card glass" aria-label="Einstellungen">
      <h2>Einstellungen</h2>
      <ul className="plain-list">
        <li>
          <strong>Name:</strong> {host.name}
        </li>
        <li>
          <strong>Verbindung:</strong> {local ? "lokal (auf diesem Rechner läuft die App)" : `SSH, ${host.username}@${host.address}:${host.port}`}
        </li>
        <li>
          <strong>Projektordner:</strong> {host.projectsDir ?? DEFAULT_PROJECTS}
        </li>
        <li>
          <strong>Claude-Pfad:</strong> {host.claudePath ?? DEFAULT_CLAUDE}
        </li>
      </ul>
      <div>
        <button className="btn" onClick={() => setEditing(true)}>
          Bearbeiten
        </button>
      </div>
    </section>
  );
}

// Host ändern: Name, Adresse, Port, Benutzer, Projektordner, Claude-Pfad. Ändern sich Adresse oder Port, gilt der
// gemerkte Fingerabdruck nicht mehr: dann wird er neu abgerufen, mit dem Host verglichen und bestätigt.
function EditHost({ host, onClose, onUnauthorized }: { host: HostEntry; onClose: () => void; onUnauthorized: () => void }) {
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
      setMsg("Keine Verbindung zum Server.");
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
      const res = await call("POST", "/api/hosts/scan", { address: address.trim(), port: portNum });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      setKeys(((await res.json()) as { keys: ScanKey[] }).keys);
    });
  };

  return (
    <section className="card glass" aria-label="Host bearbeiten">
      <h2>Einstellungen bearbeiten</h2>
      <form className="new-form" onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={field(setName)} maxLength={40} required />
        </label>
        {!local && (
          <>
            <label className="field">
              <span>Adresse (IP oder DNS-Name)</span>
              <input value={address} onChange={field(setAddress)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <div className="inline-form">
              <label className="field">
                <span>Port</span>
                <input value={port} onChange={field(setPort)} inputMode="numeric" required />
              </label>
              <label className="field">
                <span>SSH-Benutzer</span>
                <input value={username} onChange={field(setUsername)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              </label>
            </div>
          </>
        )}
        <label className="field">
          <span>Projektordner auf dem Host</span>
          <input value={projectsDir} onChange={field(setProjectsDir)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </label>
        <label className="field">
          <span>Pfad von Claude Code auf dem Host</span>
          <input value={claudePath} onChange={field(setClaudePath)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </label>
        <p className="muted small">
          Pfade: absolut oder mit <code>~/</code> am Anfang. Den Projektordner kannst du nur ändern, solange der Host keine Claude Code
          Sessions in der App hat, sonst würden sie beim nächsten Start in einem leeren Ordner landen.
          {local && (
            <>
              {" "}
              Was du hier einträgst, gilt vor der Konfigurationsdatei des Dienstes auf dem Pi (<code>~/.config/tmux-manager.env</code>);
              trägst du den bisherigen Wert wieder ein, gilt wieder die Datei.
            </>
          )}
        </p>
        {userChanged && (
          <>
            <p className="muted small">
              Der Schlüssel der App muss auch für den neuen Benutzer eingetragen sein. Hat der Host Claude Code Sessions in der App, geht der
              Wechsel nur mit einem absoluten Projektordner, weil <code>~/</code> sonst auf ein anderes Home zeigt. Die tmux-Sessions des alten
              Benutzers sieht die App danach nicht mehr (Einträge stehen auf „beendet“).
            </p>
            <SshKeyHint username={username} />
          </>
        )}
        {!shown && (
          <div className="inline-form">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {addressChanged ? "Fingerabdruck abrufen" : "Speichern"}
            </button>
            <button className="btn btn-ghost" type="button" onClick={onClose}>
              Abbrechen
            </button>
          </div>
        )}
      </form>
      {msg && <p role="alert">{msg}</p>}
      {shown && (
        <div className="fp">
          <p>Fingerabdruck unter der neuen Adresse ({shown.type}):</p>
          <code className="fp-value">{shown.fingerprint}</code>
          <p className="muted small">
            Vergleiche ihn auf dem Host mit <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>. Nur wenn beide gleich sind,
            bestätigen. Die App merkt sich dann diesen Host-Schlüssel anstelle des alten.
          </p>
          <div className="inline-form">
            <button className="btn btn-primary" onClick={() => void guarded(() => save(shown.fingerprint))} disabled={busy}>
              Stimmt, speichern
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => setKeys(null)} disabled={busy}>
              Zurück
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
