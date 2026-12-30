import { useEffect, useRef, useState } from "react";
import { AddHost } from "./AddHost";
import { goto, hostHome } from "./router";
import { useT } from "./LanguageContext";
import { useHosts } from "./useHosts";
import { useSessions } from "./useSessions";
import { Ico } from "./BtnIcon";
import { loadHost, type HostCheck } from "./Host";
import { listContainers } from "./dockerApi";
import { hintText } from "./errors";
import { chipsFor, memGb } from "./hostSummary";
import type { HostEntry } from "./useHosts";

const REFRESH_MS = 30_000;

type Facts = { check: HostCheck | null; containersRunning?: number };

// Prüfung und Containerzahl je Host, alle 30 s (nur bei sichtbarem Tab). Jeder Host lädt für sich: ein langsamer
// Fremdhost hält die anderen Zeilen nicht auf. Während einer Aktualisierung bleiben die alten Werte stehen.
function useHostFacts(hosts: HostEntry[], onUnauthorized: () => void): Record<string, Facts> {
  const [facts, setFacts] = useState<Record<string, Facts>>({});
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const key = hosts.map((h) => [h.id, h.address, h.port, h.username].join(":")).join("|");
  useEffect(() => {
    let cancelled = false;
    // Je Host höchstens eine Abfrage zugleich: ein hängender Fremdhost stapelt keine SSH-Aufrufe, und eine ältere
    // Antwort überschreibt keine neuere.
    const inflight = new Set<string>();
    const one = async (id: string) => {
      if (inflight.has(id)) return;
      inflight.add(id);
      try {
        await refresh(id);
      } finally {
        inflight.delete(id);
      }
    };
    const refresh = async (id: string) => {
      const r = await loadHost(id);
      if (cancelled) return;
      if (r.kind === "unauthorized") return unauthorized.current();
      const check = r.kind === "ok" ? r.check : null;
      setFacts((f) => ({ ...f, [id]: { check, containersRunning: f[id]?.containersRunning } }));
      if (check && check.connection === "ok" && check.docker.usable) {
        const c = await listContainers(id, "");
        if (cancelled) return;
        const running = c.ok ? c.containers.filter((x) => x.state === "running").length : undefined;
        setFacts((f) => ({ ...f, [id]: { check, containersRunning: running } }));
      } else {
        setFacts((f) => ({ ...f, [id]: { check, containersRunning: undefined } }));
      }
    };
    const all = () => {
      if (document.hidden) return;
      for (const h of hosts) void one(h.id);
    };
    all();
    const timer = setInterval(all, REFRESH_MS);
    document.addEventListener("visibilitychange", all);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", all);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return facts;
}

// Hostliste: der Pi und die per SSH angebundenen Fremdhosts. Erreichbarkeit zeigt die Host-Seite selbst.
export function HostsScreen({ add = false, onUnauthorized }: { add?: boolean; onUnauthorized: () => void }) {
  const t = useT();
  const { hosts } = useHosts();
  const { sessions, loaded } = useSessions();
  const [adding, setAdding] = useState(add);
  // „+“ in der Seitenleiste führt zu #/hosts/neu und öffnet das Formular.
  useEffect(() => {
    if (add) setAdding(true);
  }, [add]);
  const closeAdd = () => {
    setAdding(false);
    if (add) goto("#/hosts");
  };
  const facts = useHostFacts(hosts, onUnauthorized);
  // undefined, solange die Liste fehlt oder eine Session des Hosts „unbekannt“ ist (Host antwortet nicht): dann kein „0“ zeigen.
  const runningSessions = (hostId: string) => {
    if (!loaded) return undefined;
    const own = sessions.filter((x) => x.hostId === hostId);
    return own.some((x) => x.status === "unbekannt") ? undefined : own.filter((x) => x.status === "läuft").length;
  };

  // Zweite Zeile: Gerät, Betriebssystem, Größe; bei Fremdhosts der Zugang. Nicht erreichbar: der Grund statt der Hardware.
  const detailLine = (h: HostEntry, check: HostCheck | null | undefined) => {
    const parts: string[] = [];
    if (check === null || (check && check.connection !== "ok")) {
      parts.push(t("hostsScreen.unreachable"));
    } else if (check) {
      const hw = check.hardware;
      if (hw?.model) parts.push(hw.model);
      if (hw?.os) parts.push(hw.os);
      if (hw?.cores) parts.push(t(hw.cores === 1 ? "hostsScreen.cores.one" : "hostsScreen.cores.other", { count: hw.cores }));
      if (hw?.memMb) parts.push(t("hostsScreen.ram", { gb: memGb(hw.memMb) }));
    }
    if (h.kind === "local") {
      if (!parts.length) parts.push(t("hostsScreen.thisPi"));
    } else {
      parts.push(`${h.username}@${h.address}:${h.port}`);
    }
    return parts.join(" · ");
  };

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{t("hostsScreen.title")}</h1>
        {!adding && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Ico name="plus" />{t("hostsScreen.add")}
          </button>
        )}
      </header>
      {adding && <AddHost onClose={closeAdd} onUnauthorized={onUnauthorized} />}
      <section className="card glass" aria-label={t("hostsScreen.hosts")}>
        <h2>{t("hostsScreen.hosts")}</h2>
        <ul className="session-list">
          {hosts.map((h) => (
            <HostRow key={h.id} host={h} facts={facts[h.id]} sessionsRunning={runningSessions(h.id)} detail={detailLine} />
          ))}
        </ul>
      </section>
    </>
  );
}

function HostRow({ host, facts, sessionsRunning, detail }: { host: HostEntry; facts: Facts | undefined; sessionsRunning: number | undefined; detail: (h: HostEntry, c: HostCheck | null | undefined) => string }) {
  const t = useT();
  const check = facts?.check;
  const chips = chipsFor({ check, containersRunning: facts?.containersRunning, sessionsRunning, noSessions: host.localSessions === false });
  const down = check === null || (!!check && check.connection !== "ok");
  const why = check && check.connection !== "ok" ? hintText(check.hintCode, check.hint) : undefined;
  return (
    <li className={`session-row host-row${down ? " is-down" : ""}`}>
      <a className="session-pick" href={hostHome(host)} title={why}>
        <span className="session-info">
          <span className="host-title">
            <span className="session-name">{host.name}</span>
            {chips.map((c) => {
              const label = t(c.labelKey, { count: c.count ?? 0 });
              return (
                <span key={c.kind} className={`host-chip${c.dim ? " is-dim" : ""}`} title={label} aria-label={label}>
                  <Ico name={c.kind} />
                  {c.value}
                </span>
              );
            })}
          </span>
          <span className="session-meta">{detail(host, check)}</span>
        </span>
        <span className="muted" aria-hidden="true">›</span>
      </a>
    </li>
  );
}
