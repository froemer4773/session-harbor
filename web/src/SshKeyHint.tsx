import { useEffect, useState } from "react";

// Zeigt den öffentlichen SSH-Schlüssel der App zum Eintragen auf dem Zielhost.
export function SshKeyHint({ username }: { username?: string }) {
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    fetch("/api/hosts/ssh-key")
      .then(async (r) => (r.ok ? setKey(((await r.json()) as { publicKey: string }).publicKey) : setMsg("Der Schlüssel ist nicht verfügbar.")))
      .catch(() => setMsg("Der Schlüssel ist nicht verfügbar."));
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(key);
      setMsg("Kopiert.");
    } catch {
      setMsg("Kopieren nicht möglich, bitte von Hand markieren.");
    }
  }

  return (
    <div className="keyhint">
      <p className="muted small">
        Öffentlicher Schlüssel der App. Auf dem Host als {username ?? "Benutzer"} an die Datei{" "}
        <code>~/.ssh/authorized_keys</code> anhängen (eine Zeile):
      </p>
      <textarea className="input keybox" readOnly rows={3} value={key} onFocus={(e) => e.currentTarget.select()} aria-label="Öffentlicher SSH-Schlüssel" />
      <div className="inline-form">
        <button className="btn" type="button" onClick={() => void copy()} disabled={!key}>
          Schlüssel kopieren
        </button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
    </div>
  );
}
