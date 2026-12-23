import { useEffect, useState } from "react";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";

// Zeigt den öffentlichen SSH-Schlüssel der App zum Eintragen auf dem Zielhost.
export function SshKeyHint({ username }: { username?: string }) {
  const t = useT();
  const [key, setKey] = useState("");
  // Meldung als Schlüssel statt Text, damit sie bei einem Sprachwechsel mitwechselt.
  const [msg, setMsg] = useState<"unavailable" | "copied" | "copyFailed" | "">("");

  useEffect(() => {
    fetch("/api/hosts/ssh-key")
      .then(async (r) => (r.ok ? setKey(((await r.json()) as { publicKey: string }).publicKey) : setMsg("unavailable")))
      .catch(() => setMsg("unavailable"));
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(key);
      setMsg("copied");
    } catch {
      setMsg("copyFailed");
    }
  }

  return (
    <div className="keyhint">
      <p className="muted small">
        {t("sshKeyHint.before", { user: username ?? t("sshKeyHint.userFallback") })} <code>~/.ssh/authorized_keys</code>{" "}
        {t("sshKeyHint.after")}
      </p>
      <textarea className="input keybox" readOnly rows={3} value={key} onFocus={(e) => e.currentTarget.select()} aria-label={t("sshKeyHint.aria")} />
      <div className="inline-form">
        <button className="btn" type="button" onClick={() => void copy()} disabled={!key}>
          <Ico name="copy" />{t("sshKeyHint.copy")}
        </button>
        {msg && <span className="muted small">{t(`sshKeyHint.${msg}`)}</span>}
      </div>
    </div>
  );
}
