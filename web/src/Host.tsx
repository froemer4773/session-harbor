import { useCallback, useEffect, useState } from "react";
import { hintText } from "./errors";
import { intlLocale, type Translate } from "./i18n";
import { useT } from "./LanguageContext";
import { SshKeyHint } from "./SshKeyHint";
import { HostEntry } from "./useHosts";
import { Ico } from "./BtnIcon";

export type Login = {
  state: "angemeldet" | "nicht angemeldet" | "nicht prüfbar" | "nicht installiert";
  expiresAt?: string;
  expired?: boolean;
  hint?: string;
  hintCode?: string;
};

export type DockerInfo = { installed: boolean; version?: string; path?: string; usable: boolean; hintCode?: string };

export type HostInfo = {
  tmux: { installed: boolean; version?: string; path?: string };
  claude: { installed: boolean; version?: string; path: string };
  docker: DockerInfo;
  login: Login;
  user: { name: string; home: string; projectsDir: string; projectsDirExists: boolean };
  /** Größe des Hosts (Dashboard-Zeile); fehlt, wenn nichts zu lesen war. */
  hardware?: { model?: string; os?: string; cores?: number; memMb?: number };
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

// Die Sprache wird beim Aufruf gelesen, nicht beim Laden des Moduls.
export const dateOnly = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(), { dateStyle: "medium" });


function dockerText(d: DockerInfo, t: Translate): string {
  if (!d.installed) return t("hostDetails.dockerNotFound");
  const extra = `${d.version ? `, ${d.version}` : ""}${d.path ? ` (${d.path})` : ""}`;
  if (d.usable) return t("hostDetails.dockerUsable") + extra;
  return t("hostDetails.dockerUnusable", { hint: hintText(d.hintCode, undefined) ?? "?" }) + extra;
}

// Die Werte von `login.state` kommen so von der Schnittstelle; angezeigt wird der Text aus dem Wörterbuch.
function loginText(login: Login, t: Translate): string {
  switch (login.state) {
    case "angemeldet": {
      if (login.expiresAt && login.expired) return t("hostDetails.loginExpired", { date: dateOnly(login.expiresAt) });
      return login.expiresAt ? t("hostDetails.loginUntil", { date: dateOnly(login.expiresAt) }) : t("hostDetails.loginOk");
    }
    case "nicht angemeldet":
      return t("hostDetails.loginNone");
    case "nicht prüfbar": {
      const hint = hintText(login.hintCode, login.hint);
      return hint ? t("hostDetails.loginUnknownHint", { hint }) : t("hostDetails.loginUnknown");
    }
    case "nicht installiert":
      return t("hostDetails.loginNotInstalled");
  }
}

export function Host({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const t = useT();
  const [check, setCheck] = useState<HostCheck | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(false);
    const r = await loadHost(host.id);
    setBusy(false);
    if (r.kind === "unauthorized") return onUnauthorized();
    if (r.kind === "error") return setError(true);
    setCheck(r.check);
  }, [host.id, onUnauthorized]);

  useEffect(() => {
    setCheck(null);
    void load();
  }, [load]);

  const info = check && check.connection === "ok" ? check : null;
  return (
    <section className="card glass host" aria-label={t("hostDetails.aria")}>
      <h2>{t("hostDetails.title")}</h2>
      {error && <p role="alert">{t("hostDetails.loadError")}</p>}
      {!check && !error && <p className="muted">{host.kind === "ssh" ? t("hostDetails.checkingSsh") : t("hostDetails.loading")}</p>}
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
              ? `${t("hostDetails.installed")}${info.tmux.version ? `, ${info.tmux.version}` : ""}${info.tmux.path ? ` (${info.tmux.path})` : ""}`
              : t("hostDetails.notFound")}
            {!info.tmux.installed && host.kind === "ssh" && t("hostDetails.tmuxInstallHint")}
          </li>
          <li>
            <strong>Claude Code:</strong>{" "}
            {info.claude.installed
              ? `${t("hostDetails.installed")}${info.claude.version ? `, ${info.claude.version}` : ""} (${info.claude.path})`
              : t("hostDetails.claudeNotFound", { path: info.claude.path })}
          </li>
          <li>
            <strong>Docker:</strong> {dockerText(info.docker, t)}
          </li>
          <li>
            <strong>{t("hostDetails.loginLabel")}</strong> {loginText(info.login, t)}
          </li>
          <li>
            <strong>{host.kind === "ssh" ? t("hostDetails.userOnHost") : t("hostDetails.userOfApp")}</strong>{" "}
            {t("hostDetails.userLine", { name: info.user.name, home: info.user.home })}
          </li>
          <li>
            <strong>{t("hostDetails.projectsDir")}</strong> {info.user.projectsDir}
            {info.user.projectsDirExists ? "" : ` ${t("hostDetails.projectsDirMissing")}`}
          </li>
        </ul>
      )}
      <p className="muted small">{t("hostDetails.note")}</p>
      <div>
        <button className="btn" onClick={() => void load()} disabled={busy}>
          <Ico name="refresh" />{t("hostDetails.recheck")}
        </button>
      </div>
    </section>
  );
}
