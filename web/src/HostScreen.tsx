import { useEffect, useState } from "react";
import { Backup } from "./Backup";
import { call, errorText } from "./api";
import { withReauth } from "./authConfig";
import { HostConnection } from "./EditHost";
import { Host, loadHost } from "./Host";
import { forgetHost } from "./dockerJobsStore";
import { HostDocker } from "./HostDocker";
import { HostSessions } from "./HostSessions";
import { HostShell } from "./HostShell";
import { HostStatus } from "./HostStatus";
import { NewSessionForm } from "./NewSessionForm";
import type { Key } from "./i18n";
import { useT } from "./LanguageContext";
import { goto, HostTab, hostHref, useIsDesktop } from "./router";
import { HostEntry, useHosts } from "./useHosts";
import { Ico } from "./BtnIcon";

// Reiter eines Hosts. Shell, Details und Sicherung gibt es immer, „Docker“ nur bei nutzbarem Docker (nach Details). „Claude Code Sessions“ steht vorn und nur da,
// wo es nutzbar ist: auf dem Pi immer, auf Fremdhosts erst, wenn der Host erreichbar ist und tmux und Claude Code
// dort installiert sind. Sonst ist Shell der erste Reiter (dort lässt sich nachinstallieren).
const SESSIONS_TAB = { tab: "sessions" as HostTab, label: "hostScreen.tabSessions" as Key };
const DOCKER_TAB = { tab: "docker" as HostTab, label: "hostScreen.tabDocker" as Key };
const BASE_TABS: { tab: HostTab; label: Key }[] = [
  { tab: "shell", label: "hostScreen.tabShell" },
  { tab: "details", label: "hostScreen.tabDetails" },
  { tab: "sicherung", label: "hostScreen.tabBackup" },
];

function RemoveHost({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const t = useT();
  const { reload } = useHosts();
  const [msg, setMsg] = useState("");

  async function remove() {
    if (!confirm(t("hostScreen.confirmRemove", { name: host.name }))) return;
    try {
      const res = await withReauth(() => call("DELETE", `/api/hosts/${host.id}`), onUnauthorized, setMsg);
      if (!res) return;
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) return setMsg(await errorText(res));
      forgetHost(host.id);
      await reload();
      goto("#/hosts");
    } catch {
      setMsg(t("app.noConnection"));
    }
  }

  return (
    <section className="card glass" aria-label={t("hostScreen.remove")}>
      <h2>{t("hostScreen.remove")}</h2>
      <p className="muted small">
        {t("hostScreen.removeHint")} <code>~/.ssh/authorized_keys</code> {t("hostScreen.removeHintEnd")}
      </p>
      <div>
        <button className="btn btn-danger" onClick={() => void remove()}>
          <Ico name="trash" />{t("hostScreen.remove")}
        </button>
      </div>
      {msg && <p role="alert">{msg}</p>}
    </section>
  );
}

// Ob die Reiter „Claude Code Sessions“ und „Docker“ angeboten werden (null = Prüfung läuft noch).
// Sessions: Pi immer, Fremdhost nach der Prüfung (erreichbar, tmux und Claude da). Docker: Pi und Fremdhost,
// wenn Docker nutzbar ist. Wird bei jedem Reiterwechsel neu abgefragt (der Server merkt sich das Ergebnis 5 s),
// damit nach einer Installation in der Shell der Reiter erscheint.
type HostReady = { sessions: boolean | null; docker: boolean | null };

function useHostReady(host: HostEntry | undefined, tab: HostTab, onUnauthorized: () => void): HostReady {
  const [ready, setReady] = useState<{ key: string; sessions: boolean; docker: boolean } | null>(null);
  const id = host?.id;
  const ssh = host?.kind === "ssh";
  const key = host ? [host.id, host.address, host.port, host.username, host.projectsDir, host.claudePath].join("|") : "";
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void loadHost(id).then((r) => {
      if (cancelled) return;
      if (r.kind === "unauthorized") return onUnauthorized();
      const c = r.kind === "ok" ? r.check : null;
      const ok = !!c && c.connection === "ok";
      setReady({ key, sessions: ok && c.tmux.installed && c.claude.installed, docker: ok && c.docker.usable });
    });
    return () => {
      cancelled = true;
    };
  }, [id, ssh, key, tab, onUnauthorized]);
  if (!host) return { sessions: false, docker: false };
  const known = ready && ready.key === key ? ready : null;
  return { sessions: ssh ? (known ? known.sessions : null) : host.localSessions !== false, docker: known ? known.docker : null };
}

export function HostScreen({ id, tab, onUnauthorized }: { id: string; tab: HostTab; onUnauthorized: () => void }) {
  const t = useT();
  const isDesktop = useIsDesktop();
  const { hosts, loaded } = useHosts();
  const host = hosts.find((h) => h.id === id);
  const { sessions: sessionsReady, docker: dockerReady } = useHostReady(host, tab, onUnauthorized);

  if (!host) {
    return (
      <section className="card glass" aria-label={t("hostScreen.notFound")}>
        {loaded ? (
          <>
            <h1>{t("hostScreen.notFound")}</h1>
            <p className="muted">
              {t("hostScreen.notFoundHint")} <a href="#/hosts">{t("hostScreen.toList")}</a>
            </p>
          </>
        ) : (
          <p className="muted">{t("boot.loading")}</p>
        )}
      </section>
    );
  }

  const local = host.kind === "local";
  // Nach einer Änderung des Hosts (Adresse, Benutzer, Pfade) die Prüfung neu laden.
  const hostKey = [host.id, host.address, host.port, host.username, host.projectsDir, host.claudePath].join("|");
  // null = Prüfung des Fremdhosts läuft noch
  const allTabs = dockerReady ? [...BASE_TABS.slice(0, 2), DOCKER_TAB, ...BASE_TABS.slice(2)] : BASE_TABS;
  // Ohne lokale Sessions gibt es dort auch nichts zu sichern.
  const baseTabs = host.localSessions === false ? allTabs.filter((x) => x.tab !== "sicherung") : allTabs;
  const tabs = sessionsReady ? [SESSIONS_TAB, ...baseTabs] : baseTabs;
  // Am Desktop steht das Formular neben der Liste, am Handy ist „neu“ ein eigener Bildschirm.
  const mobileNew = tab === "neu" && !isDesktop;
  const wanted: HostTab = tab === "neu" ? "sessions" : tab;
  const activeTab: HostTab = tabs.some((x) => x.tab === wanted) ? wanted : tabs[0]!.tab;

  let content;
  if (sessionsReady === null && wanted === "sessions") {
    // Startseite eines Fremdhosts: erst wissen, ob es Sessions gibt, sonst würde kurz die Shell geöffnet.
    content = (
      <section className="card glass" aria-label={t("hostScreen.checkingLabel")}>
        <p className="muted">{t("hostScreen.checking")}</p>
      </section>
    );
  } else if (dockerReady === null && wanted === "docker") {
    // Direkter Aufruf des Reiters: erst die Prüfung abwarten, sonst würde kurz ein anderer Reiter erscheinen.
    content = (
      <section className="card glass" aria-label={t("hostScreen.checkingLabel")}>
        <p className="muted">{t("boot.loading")}</p>
      </section>
    );
  } else if (mobileNew && sessionsReady) {
    content = (
      <section className="card glass form-card" aria-label={t("hostScreen.newSession")}>
        <h2>{t("hostScreen.newSession")}</h2>
        <NewSessionForm hostId={host.id} autoFocus />
      </section>
    );
  } else if (activeTab === "shell") {
    content = <HostShell key={host.id} host={host} onUnauthorized={onUnauthorized} />;
  } else if (activeTab === "details") {
    content = (
      <>
        <Host key={hostKey} host={host} onUnauthorized={onUnauthorized} />
        <HostConnection host={host} onUnauthorized={onUnauthorized} />
        {!local && <RemoveHost host={host} onUnauthorized={onUnauthorized} />}
      </>
    );
  } else if (activeTab === "docker") {
    content = <HostDocker key={host.id} host={host} onUnauthorized={onUnauthorized} />;
  } else if (activeTab === "sicherung") {
    content = <Backup hostId={host.id} onUnauthorized={onUnauthorized} />;
  } else {
    content = <HostSessions hostId={host.id} focusForm={tab === "neu"} />;
  }

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{host.name}</h1>
        <HostStatus key={hostKey} hostId={host.id} noSessions={host.localSessions === false} onUnauthorized={onUnauthorized} />
      </header>
      <nav className="subtabs" aria-label={t("hostScreen.areas")}>
        {tabs.map((tab) => (
          <a
            key={tab.tab}
            className={"subtab" + (tab.tab === activeTab ? " active" : "")}
            href={hostHref(host.id, tab.tab)}
            aria-current={tab.tab === activeTab ? "page" : undefined}
          >
            {t(tab.label)}
          </a>
        ))}
      </nav>
      {content}
    </>
  );
}
