import { useEffect, useState } from "react";
import { Backup } from "./Backup";
import { call, errorText } from "./api";
import { HostConnection } from "./EditHost";
import { Host, loadHost } from "./Host";
import { HostSessions } from "./HostSessions";
import { HostShell } from "./HostShell";
import { HostStatus } from "./HostStatus";
import { NewSessionForm } from "./NewSessionForm";
import { goto, HostTab, hostHref, useIsDesktop } from "./router";
import { HostEntry, useHosts } from "./useHosts";

// Reiter eines Hosts. Shell, Details und Sicherung gibt es immer. „Claude Code Sessions“ steht vorn und nur da,
// wo es nutzbar ist: auf dem Pi immer, auf Fremdhosts erst, wenn der Host erreichbar ist und tmux und Claude Code
// dort installiert sind. Sonst ist Shell der erste Reiter (dort lässt sich nachinstallieren).
const SESSIONS_TAB = { tab: "sessions" as HostTab, label: "Claude Code Sessions" };
const BASE_TABS: { tab: HostTab; label: string }[] = [
  { tab: "shell", label: "Shell" },
  { tab: "details", label: "Details" },
  { tab: "sicherung", label: "Sicherung" },
];

function RemoveHost({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const { reload } = useHosts();
  const [msg, setMsg] = useState("");

  async function remove() {
    if (!confirm(`Host „${host.name}“ aus der App entfernen? Seine Session-Einträge in der App werden gelöscht. Auf dem Host selbst wird nichts verändert, laufende tmux-Sessions dort laufen weiter.`)) return;
    const res = await call("DELETE", `/api/hosts/${host.id}`);
    if (res.status === 401) return onUnauthorized();
    if (!res.ok) return setMsg(await errorText(res));
    await reload();
    goto("#/hosts");
  }

  return (
    <section className="card glass" aria-label="Host entfernen">
      <h2>Host entfernen</h2>
      <p className="muted small">
        Entfernt nur den Eintrag in der App und den gemerkten Host-Schlüssel. Den App-Schlüssel in{" "}
        <code>~/.ssh/authorized_keys</code> auf dem Host solltest du dort selbst löschen.
      </p>
      <div>
        <button className="btn btn-danger" onClick={() => void remove()}>
          Host entfernen
        </button>
      </div>
      {msg && <p role="alert">{msg}</p>}
    </section>
  );
}

// Ob der Reiter „Claude Code Sessions“ angeboten wird. Pi: ja. Fremdhost: nach der Prüfung (null, solange sie läuft).
// Wird bei jedem Reiterwechsel neu abgefragt (der Server merkt sich das Ergebnis 5 s), damit nach einer
// Installation in der Shell der Reiter erscheint.
function useSessionsReady(host: HostEntry | undefined, tab: HostTab, onUnauthorized: () => void): boolean | null {
  const [ready, setReady] = useState<{ key: string; ok: boolean } | null>(null);
  const id = host?.id;
  const ssh = host?.kind === "ssh";
  const key = host ? [host.id, host.address, host.port, host.username, host.projectsDir, host.claudePath].join("|") : "";
  useEffect(() => {
    if (!id || !ssh) return;
    let cancelled = false;
    void loadHost(id).then((r) => {
      if (cancelled) return;
      if (r.kind === "unauthorized") return onUnauthorized();
      const c = r.kind === "ok" ? r.check : null;
      setReady({ key, ok: !!c && c.connection === "ok" && c.tmux.installed && c.claude.installed });
    });
    return () => {
      cancelled = true;
    };
  }, [id, ssh, key, tab, onUnauthorized]);
  if (!host) return false;
  if (!ssh) return true;
  return ready && ready.key === key ? ready.ok : null;
}

export function HostScreen({ id, tab, onUnauthorized }: { id: string; tab: HostTab; onUnauthorized: () => void }) {
  const isDesktop = useIsDesktop();
  const { hosts, loaded } = useHosts();
  const host = hosts.find((h) => h.id === id);
  const sessionsReady = useSessionsReady(host, tab, onUnauthorized);

  if (!host) {
    return (
      <section className="card glass" aria-label="Host nicht gefunden">
        {loaded ? (
          <>
            <h1>Host nicht gefunden</h1>
            <p className="muted">
              Diesen Host gibt es nicht. <a href="#/hosts">Zur Hostliste</a>
            </p>
          </>
        ) : (
          <p className="muted">lade …</p>
        )}
      </section>
    );
  }

  const local = host.kind === "local";
  // Nach einer Änderung des Hosts (Adresse, Benutzer, Pfade) die Prüfung neu laden.
  const hostKey = [host.id, host.address, host.port, host.username, host.projectsDir, host.claudePath].join("|");
  // null = Prüfung des Fremdhosts läuft noch
  const tabs = sessionsReady ? [SESSIONS_TAB, ...BASE_TABS] : BASE_TABS;
  // Am Desktop steht das Formular neben der Liste, am Handy ist „neu“ ein eigener Bildschirm.
  const mobileNew = tab === "neu" && !isDesktop;
  const wanted: HostTab = tab === "neu" ? "sessions" : tab;
  const activeTab: HostTab = tabs.some((t) => t.tab === wanted) ? wanted : tabs[0]!.tab;

  let content;
  if (sessionsReady === null && wanted === "sessions") {
    // Startseite eines Fremdhosts: erst wissen, ob es Sessions gibt, sonst würde kurz die Shell geöffnet.
    content = (
      <section className="card glass" aria-label="Host wird geprüft">
        <p className="muted">prüfe per SSH …</p>
      </section>
    );
  } else if (mobileNew && sessionsReady) {
    content = (
      <section className="card glass form-card" aria-label="Neue Claude Code Session">
        <h2>Neue Claude Code Session</h2>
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
  } else if (activeTab === "sicherung") {
    content = <Backup hostId={host.id} onUnauthorized={onUnauthorized} />;
  } else {
    content = <HostSessions hostId={host.id} focusForm={tab === "neu"} />;
  }

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{host.name}</h1>
        <HostStatus key={hostKey} hostId={host.id} onUnauthorized={onUnauthorized} />
      </header>
      <nav className="subtabs" aria-label="Bereiche des Hosts">
        {tabs.map((t) => (
          <a
            key={t.tab}
            className={"subtab" + (t.tab === activeTab ? " active" : "")}
            href={hostHref(host.id, t.tab)}
            aria-current={t.tab === activeTab ? "page" : undefined}
          >
            {t.label}
          </a>
        ))}
      </nav>
      {content}
    </>
  );
}
