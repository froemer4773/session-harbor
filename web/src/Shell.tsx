import { ReactNode } from "react";
import { hostHome, Route, terminalHref } from "./router";
import { useHosts } from "./useHosts";
import { sessionStatusText } from "./SessionRow";
import { useSessions } from "./useSessions";

function Brand() {
  return (
    <a className="brand" href="#/hosts" aria-label="SessionHarbor, zur Hostliste">
      <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width="36" height="30" />
      <span>SessionHarbor</span>
    </a>
  );
}

function NavLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <a className={"nav-item" + (active ? " active" : "")} href={href} aria-current={active ? "page" : undefined}>
      {children}
    </a>
  );
}

// Rahmen um alle Bildschirme: feste Seitenleiste am Desktop (Dashboard, Hosts, Claude Code, Einstellungen, Profil), Tab-Leiste am Handy.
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
  const { sessions, error, clearError } = useSessions();
  const { hosts } = useHosts();
  const last = lastTerminal !== null && sessions.some((s) => s.id === lastTerminal) ? lastTerminal : null;
  const inTerminal = route.name === "terminal";
  // Handy: Im geöffneten Terminal gehört der ganze Bildschirm dem Terminal, ohne Tab-Leiste.
  const fullTerminal = (route.name === "terminal" && route.id !== null) || (route.name === "host" && route.tab === "shell");
  const hostsActive = route.name === "hosts" || route.name === "host";

  return (
    <div className={`shell route-${route.name}${fullTerminal ? " full-terminal" : ""}`}>
      <aside className="sidebar glass only-desktop">
        <Brand />
        {/* Fester erster Eintrag: führt immer zur Startseite (Hostliste, dort auch „Host hinzufügen“). */}
        <NavLink href="#/hosts" active={route.name === "hosts"}>
          Dashboard
        </NavLink>
        <div className="side-label">HOSTS</div>
        <nav className="nav" aria-label="Hosts">
          {hosts.map((h) => (
            <NavLink key={h.id} href={hostHome(h)} active={route.name === "host" && route.id === h.id}>
              {h.name}
            </NavLink>
          ))}
        </nav>
        <div className="side-label">CLAUDE CODE</div>
        <nav className="side-sessions" aria-label="Claude Code Sessions">
          {sessions.length === 0 && <p className="muted small side-empty">Keine Claude Code Sessions</p>}
          {hosts.map((h) => {
            const own = sessions.filter((s) => s.hostId === h.id);
            if (own.length === 0) return null;
            return (
              <div key={h.id} className="side-group">
                {hosts.length > 1 && <div className="side-host">{h.name}</div>}
                {own.map((s) => {
                  const active = route.name === "terminal" && route.id === s.id;
                  const running = s.status === "läuft";
                  return (
                    <a
                      key={s.id}
                      className={"side-session" + (active ? " active" : "")}
                      href={terminalHref(s.id)}
                      aria-current={active ? "page" : undefined}
                    >
                      <span className="side-session-name">{s.name}</span>
                      <span className={"status " + (running ? "on" : "off")}>{sessionStatusText(s)}</span>
                    </a>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="spacer" />
        <NavLink href="#/einstellungen" active={route.name === "einstellungen"}>
          Einstellungen
        </NavLink>
        <a
          className={"profile-link" + (route.name === "profil" ? " active" : "")}
          href="#/profil"
          aria-label={`Profil von ${username}`}
          aria-current={route.name === "profil" ? "page" : undefined}
        >
          <span className="avatar" aria-hidden="true">
            {username.charAt(0).toUpperCase()}
          </span>
          <span>{username}</span>
        </a>
      </aside>

      <main className="content">
        {error && (
          <div className="banner" role="alert">
            <span>{error}</span>
            <button className="btn btn-ghost" onClick={clearError}>
              Schließen
            </button>
          </div>
        )}
        {children}
      </main>

      {!fullTerminal && (
        <nav className="tabbar glass only-mobile" aria-label="Hauptnavigation">
          <a className={"tab" + (hostsActive ? " active" : "")} href="#/hosts">
            Dashboard
          </a>
          <a className={"tab" + (inTerminal ? " active" : "")} href={terminalHref(last)}>
            Claude Code
          </a>
          <a className={"tab" + (route.name === "einstellungen" ? " active" : "")} href="#/einstellungen">
            Einstellungen
          </a>
          <a className={"tab" + (route.name === "profil" ? " active" : "")} href="#/profil">
            Profil
          </a>
        </nav>
      )}
    </div>
  );
}
