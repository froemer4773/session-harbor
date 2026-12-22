import { useCallback, useEffect, useState } from "react";
import { hintText } from "./errors";
import { SshKeyHint } from "./SshKeyHint";
import { HostEntry } from "./useHosts";

export type Login = {
  state: "angemeldet" | "nicht angemeldet" | "nicht prüfbar" | "nicht installiert";
  expiresAt?: string;
  expired?: boolean;
  hint?: string;
  hintCode?: string;
};

export type HostInfo = {
  tmux: { installed: boolean; version?: string; path?: string };
  claude: { installed: boolean; version?: string; path: string };
  login: Login;
  user: { name: string; home: string; projectsDir: string; projectsDirExists: boolean };
};

// Ergebnis der Host-Prüfung: erreichbar (mit Angaben) oder der Grund, warum nicht.
export type HostCheck =
  | ({ connection: "ok" } & HostInfo)
  | { connection: "unreachable" | "hostkey" | "auth"; hint: string; hintCode?: string };

export type HostResult = { kind: "ok"; check: HostCheck } | { kind: "unauthorized" } | { kind: "error" };

export async function loadHost(hostId: string): Promise<HostResult> {
  try {
    const res = await fetch(`/api/hosts/${encodeURIComponent(hostId)}/info`);
    if (res.status === 401) return { kind: "unauthorized" };
    if (!res.ok) return { kind: "error" };
    return { kind: "ok", check: (await res.json()) as HostCheck };
  } catch {
    return { kind: "error" };
  }
}

export const dateOnly = (iso: string) => new Date(iso).toLocaleDateString("de-DE", { dateStyle: "medium" });

function loginText(login: Login): string {
  switch (login.state) {
    case "angemeldet": {
      if (login.expiresAt && login.expired) return `⚠ angemeldet, aber der Login ist seit ${dateOnly(login.expiresAt)} abgelaufen`;
      return login.expiresAt ? `✓ angemeldet, Login gültig bis ${dateOnly(login.expiresAt)}` : "✓ angemeldet";
    }
    case "nicht angemeldet":
      return "✗ nicht angemeldet (auf dem Host mit „claude auth login“ anmelden)";
    case "nicht prüfbar": {
      const hint = hintText(login.hintCode, login.hint);
      return `? nicht prüfbar${hint ? ` (${hint})` : ""}`;
    }
    case "nicht installiert":
      return "– nicht prüfbar, Claude ist nicht installiert";
  }
}

export function Host({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const [check, setCheck] = useState<HostCheck | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    const r = await loadHost(host.id);
    setBusy(false);
    if (r.kind === "unauthorized") return onUnauthorized();
    if (r.kind === "error") return setError("Die Host-Daten konnten nicht geladen werden.");
    setCheck(r.check);
  }, [host.id, onUnauthorized]);

  useEffect(() => {
    setCheck(null);
    void load();
  }, [load]);

  const info = check && check.connection === "ok" ? check : null;
  return (
    <section className="card glass host" aria-label="Host">
      <h2>Details</h2>
      {error && <p role="alert">{error}</p>}
      {!check && !error && <p className="muted">{host.kind === "ssh" ? "prüfe per SSH …" : "lade …"}</p>}
      {check && check.connection !== "ok" && (
        <>
          <p role="alert">{hintText(check.hintCode, check.hint)}</p>
          {check.connection === "auth" && <SshKeyHint username={host.username} />}
        </>
      )}
      {info && (
        <ul className="plain-list">
          <li>
            <strong>tmux:</strong>{" "}
            {info.tmux.installed
              ? `✓ installiert${info.tmux.version ? `, ${info.tmux.version}` : ""}${info.tmux.path ? ` (${info.tmux.path})` : ""}`
              : "✗ nicht gefunden"}
            {!info.tmux.installed && host.kind === "ssh" && " – im Reiter Shell nachinstallieren, dann hier neu prüfen"}
          </li>
          <li>
            <strong>Claude Code:</strong>{" "}
            {info.claude.installed
              ? `✓ installiert${info.claude.version ? `, ${info.claude.version}` : ""} (${info.claude.path})`
              : `✗ nicht gefunden (erwartet unter ${info.claude.path})`}
          </li>
          <li>
            <strong>Claude-Login:</strong> {loginText(info.login)}
          </li>
          <li>
            <strong>Benutzer {host.kind === "ssh" ? "auf dem Host" : "der App"}:</strong> {info.user.name}, Home{" "}
            {info.user.home}. Claude Code und seine Sessions laufen unter diesem Benutzer.
          </li>
          <li>
            <strong>Projektordner:</strong> {info.user.projectsDir}
            {info.user.projectsDirExists ? "" : " (wird beim ersten Anlegen einer Claude Code Session erstellt)"}
          </li>
        </ul>
      )}
      <p className="muted small">
        Angezeigt wird, ob ein Login gespeichert ist und wann er abläuft. Ob das Abo aktuell aktiv ist, zeigt sich erst
        bei der Nutzung von Claude.
      </p>
      <div>
        <button className="btn" onClick={() => void load()} disabled={busy}>
          Neu prüfen
        </button>
      </div>
    </section>
  );
}
