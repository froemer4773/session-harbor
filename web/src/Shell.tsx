import { ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useT } from "./LanguageContext";
import { APP_VERSION, isNewer, useServerVersion } from "./version";
import { hostHome, Route, terminalHref } from "./router";
import { useHosts } from "./useHosts";
import { sessionStatusText } from "./SessionRow";
import { sessionLabel, useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";

const RAIL_KEY = "sh-nav-rail";
const GROUPS_KEY = "sh-nav-groups";
const NARROW_QUERY = "(max-width: 1099px)";

function subscribeNarrow(cb: () => void) {
  const mq = window.matchMedia(NARROW_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Speicher gesperrt: die Wahl gilt dann nur bis zum Neuladen.
  }
}

// Eingeklappt (nur Symbole): Wahl der Person gewinnt, ohne Wahl klappt die Leiste unter 1100 px von selbst ein.
function useNavRail(): [boolean, () => void] {
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_QUERY).matches);
  const [stored, setStored] = useState<string | null>(() => readStored(RAIL_KEY));
  const rail = stored === null ? narrow : stored === "1";
  const toggle = () => {
    const next = rail ? "0" : "1";
    writeStored(RAIL_KEY, next);
    setStored(next);
  };
  return [rail, toggle];
}

type GroupId = "hosts" | "cc";

function useClosedGroups(): [Set<GroupId>, (id: GroupId) => void] {
  const [closed, setClosed] = useState<Set<GroupId>>(() => {
    const raw = readStored(GROUPS_KEY) ?? "";
    return new Set(raw.split(",").filter((x): x is GroupId => x === "hosts" || x === "cc"));
  });
  const toggle = (id: GroupId) => {
    setClosed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      writeStored(GROUPS_KEY, [...next].join(","));
      return next;
    });
  };
  return [closed, toggle];
}

function Icon({ name }: { name: "dashboard" | "settings" | "chevron" | "plus" | "server" | "terminal" }) {
  const common = { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
  switch (name) {
    case "dashboard":
      return (
        <svg className="sb-ico" viewBox="0 0 24 24" strokeWidth="1.9" {...common}>
          <rect x="3" y="3" width="7.5" height="9" rx="2" />
          <rect x="13.5" y="3" width="7.5" height="5" rx="2" />
          <rect x="13.5" y="11" width="7.5" height="10" rx="2" />
          <rect x="3" y="15" width="7.5" height="6" rx="2" />
        </svg>
      );
    case "settings":
      return (
        <svg className="sb-ico" viewBox="0 0 24 24" strokeWidth="1.9" {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
        </svg>
      );
    case "server":
      return (
        <svg className="sb-ico" viewBox="0 0 24 24" strokeWidth="1.9" {...common}>
          <rect x="3" y="4" width="18" height="7" rx="2" />
          <rect x="3" y="13" width="18" height="7" rx="2" />
          <path d="M7 7.5h.01M7 16.5h.01" />
        </svg>
      );
    case "terminal":
      return (
        <svg className="sb-ico" viewBox="0 0 24 24" strokeWidth="1.9" {...common}>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="m7.5 10 3 2.5-3 2.5M13 15.5h3.5" />
        </svg>
      );
    case "chevron":
      return (
        <svg viewBox="0 0 24 24" strokeWidth="2.6" {...common}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      );
    case "plus":
      return (
        <svg viewBox="0 0 24 24" strokeWidth="2.2" {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
  }
}

function Brand() {
  const t = useT();
  return (
    <a className="brand" href="#/hosts" aria-label={t("nav.brandLabel")}>
      <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width="36" height="30" />
      <span className="sb-text">SessionHarbor</span>
    </a>
  );
}

// Eintrag der Seitenleiste: Symbol links, Text rechts. Eingeklappt bleibt das Symbol, der Name erscheint als Hinweis (data-tip).
function SideItem({
  href,
  active,
  tip,
  label,
  icon,
  extra,
  sub,
}: {
  href: string;
  active: boolean;
  tip: string;
  label: string;
  icon: ReactNode;
  extra?: ReactNode;
  sub?: boolean;
}) {
  return (
    <a
      className={"sb-item" + (sub ? " sub" : "") + (active ? " active" : "")}
      href={href}
      data-tip={tip}
      aria-label={tip}
      aria-current={active ? "page" : undefined}
    >
      {icon}
      <span className="sb-text sb-label">{label}</span>
      {extra}
    </a>
  );
}

// Kategorie wie ein Menüpunkt: Symbol, Titel, Pfeil zum Auf- und Zuklappen. In der schmalen Leiste bleibt nur das Symbol;
// ein Klick klappt die Leiste auf (onRail), damit die Einträge der Kategorie erreichbar sind.
function GroupHead({
  title,
  icon,
  open,
  rail,
  onToggle,
  onRail,
  addHref,
  addLabel,
}: {
  title: string;
  icon: ReactNode;
  open: boolean;
  rail: boolean;
  onToggle: () => void;
  onRail: () => void;
  addHref?: string;
  addLabel?: string;
}) {
  return (
    <div className="sb-ghead">
      <button
        type="button"
        className={"sb-item sb-gtoggle" + (open ? " open" : "")}
        data-tip={title}
        aria-label={title}
        aria-expanded={rail ? false : open}
        onClick={rail ? onRail : onToggle}
      >
        {icon}
        <span className="sb-text sb-label">{title}</span>
        <span className="sb-text sb-chev">
          <Icon name="chevron" />
        </span>
      </button>
      {addHref && (
        <a className="sb-add sb-text" href={addHref} aria-label={addLabel} title={addLabel}>
          <Icon name="plus" />
        </a>
      )}
    </div>
  );
}

// Rahmen um alle Bildschirme: einklappbare Seitenleiste am Desktop (Dashboard, Hosts, Claude Code, Einstellungen, Profil), Tab-Leiste am Handy.
export function Shell({
  route,
  username,
  lastTerminal,
  children,
}: {
  route: Route;
  username: string;
  lastTerminal: number | null;
  children: ReactNode;
}) {
  const t = useT();
  const { sessions, error, clearError } = useSessions();
  const serverVersion = useServerVersion();
  const { hosts } = useHosts();
  const [rail, toggleRail] = useNavRail();
  const [closed, toggleGroup] = useClosedGroups();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleRail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const last = lastTerminal !== null && sessions.some((s) => s.id === lastTerminal) ? lastTerminal : null;
  // Handy-Tab „Claude Code“ gilt auch für die Session-Reiter eines Hosts (Liste, Neu), nicht nur fürs Terminal.
  const hostSessions = route.name === "host" && (route.tab === "sessions" || route.tab === "neu");
  const inTerminal = route.name === "terminal" || hostSessions;
  // Handy: Im geöffneten Terminal gehört der ganze Bildschirm dem Terminal, ohne Tab-Leiste.
  const fullTerminal = (route.name === "terminal" && route.id !== null) || (route.name === "host" && route.tab === "shell");
  const hostsActive = route.name === "hosts" || (route.name === "host" && !hostSessions);
  const hostName = (id: string) => hosts.find((h) => h.id === id)?.name ?? id;
  // Eingeklappt (nur Symbole) zeigt die Leiste keine Einträge der Kategorien; der Klick auf das Kategorie-Symbol klappt sie auf.
  const hostsOpen = !rail && !closed.has("hosts");
  const ccOpen = !rail && !closed.has("cc");
  const openFromRail = (id: GroupId) => {
    toggleRail();
    if (closed.has(id)) toggleGroup(id);
  };
  const sortedSessions = [...sessions].sort((a, b) => hosts.findIndex((h) => h.id === a.hostId) - hosts.findIndex((h) => h.id === b.hostId));

  return (
    <div className={`shell route-${route.name}${fullTerminal ? " full-terminal" : ""}${rail ? " rail" : ""}`}>
      <aside className="sidebar glass only-desktop">
        <button
          type="button"
          className="sb-handle"
          onClick={toggleRail}
          aria-expanded={!rail}
          aria-label={rail ? t("nav.expand") : t("nav.collapse")}
          title={t("nav.toggleTitle")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </button>
        <Brand />
        <div className="sb-scroll">
          {/* Fester erster Eintrag: führt immer zur Startseite (Hostliste, dort auch „Host hinzufügen“). */}
          <SideItem href="#/hosts" active={route.name === "hosts"} tip={t("nav.dashboard")} label={t("nav.dashboard")} icon={<Icon name="dashboard" />} />

          <nav className="sb-group" aria-label={t("nav.hosts")}>
            <GroupHead title={t("nav.hosts")} icon={<Icon name="server" />} open={hostsOpen} rail={rail} onToggle={() => toggleGroup("hosts")} onRail={() => openFromRail("hosts")} addHref="#/hosts/neu" addLabel={t("nav.addHost")} />
            {hostsOpen &&
              hosts.map((h) => (
                <SideItem
                  key={h.id}
                  href={hostHome(h)}
                  active={route.name === "host" && route.id === h.id}
                  tip={t("nav.hostTip", { name: h.name })}
                  label={h.name}
                  sub
                  icon={<i className="sb-subdot" aria-hidden="true" />}
                />
              ))}
          </nav>

          <nav className="sb-group" aria-label={t("nav.sessions")}>
            <GroupHead title={t("nav.claudeCode")} icon={<Icon name="terminal" />} open={ccOpen} rail={rail} onToggle={() => toggleGroup("cc")} onRail={() => openFromRail("cc")} />
            {ccOpen && sessions.length === 0 && <p className="muted small sb-empty sb-text">{t("nav.noSessions")}</p>}
            {ccOpen &&
              sortedSessions.map((s) => {
                const active = route.name === "terminal" && route.id === s.id;
                const running = s.status === "läuft";
                const text = sessionStatusText(s);
                return (
                  <SideItem
                    key={s.id}
                    href={terminalHref(s.id)}
                    active={active}
                    tip={hosts.length > 1 ? t("nav.sessionTipHost", { name: sessionLabel(s), status: text, host: hostName(s.hostId) }) : t("nav.sessionTip", { name: sessionLabel(s), status: text })}
                    label={sessionLabel(s)}
                    sub
                    icon={<i className={"sb-subdot " + (running ? "on" : "off")} aria-hidden="true" />}
                    extra={
                      <span className={"status sb-text " + (running ? "on" : "off")}>
                        {text}
                      </span>
                    }
                  />
                );
              })}
          </nav>
        </div>
        <div className="sb-bottom">
          <SideItem href="#/einstellungen" active={route.name === "einstellungen"} tip={t("nav.settings")} label={t("nav.settings")} icon={<Icon name="settings" />} />
          <SideItem
            href="#/profil"
            active={route.name === "profil"}
            tip={t("nav.profileTip", { name: username })}
            label={username}
            icon={
              <span className="avatar" aria-hidden="true">
                {username.charAt(0).toUpperCase()}
              </span>
            }
          />
          <div className="sb-version sb-text" title={t("nav.versionTip", { version: APP_VERSION.version, commit: APP_VERSION.commit })}>
            v{APP_VERSION.version}
          </div>
        </div>
      </aside>

      <main className="content">
        {isNewer(serverVersion) && serverVersion && (
          <div className="banner" role="status">
            <span>{t("update.available", { version: serverVersion.version })}</span>
            <button className="btn" onClick={() => window.location.reload()}>
              <Ico name="refresh" />{t("update.reload")}
            </button>
          </div>
        )}
        {error && (
          <div className="banner" role="alert">
            <span>{error}</span>
            <button className="btn btn-ghost" onClick={clearError}>
              <Ico name="close" />{t("nav.close")}
            </button>
          </div>
        )}
        {children}
      </main>

      {!fullTerminal && (
        <nav className="tabbar glass only-mobile" aria-label={t("nav.main")}>
          <a className={"tab" + (hostsActive ? " active" : "")} href="#/hosts">
            {t("nav.dashboard")}
          </a>
          <a className={"tab" + (inTerminal ? " active" : "")} href={terminalHref(last)}>
            {t("nav.claudeCode")}
          </a>
          <a className={"tab" + (route.name === "einstellungen" ? " active" : "")} href="#/einstellungen">
            {t("nav.settings")}
          </a>
          <a className={"tab" + (route.name === "profil" ? " active" : "")} href="#/profil">
            {t("nav.profile")}
          </a>
        </nav>
      )}
    </div>
  );
}
