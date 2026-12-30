import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { LOCAL_HOST } from "./router";

export interface HostEntry {
  id: string;
  name: string;
  kind: "local" | "ssh";
  address?: string;
  port?: number;
  username?: string;
  projectsDir?: string;
  claudePath?: string;
  /** Nur beim lokalen Host: false = keine Claude Code Sessions auf dem Rechner der App (Docker-Image). */
  localSessions?: boolean;
}

interface HostsApi {
  hosts: HostEntry[];
  loaded: boolean;
  reload: () => Promise<void>;
}

const LOCAL_ENTRY: HostEntry = { id: LOCAL_HOST.id, name: LOCAL_HOST.name, kind: "local" };
const Ctx = createContext<HostsApi>({ hosts: [LOCAL_ENTRY], loaded: false, reload: async () => {} });

export const useHosts = () => useContext(Ctx);

// Hostliste aus der Datenbank. Sie wird ohne SSH-Aufruf geliefert, die Seitenleiste wartet also nie auf einen Host.
export function HostsProvider({ onUnauthorized, children }: { onUnauthorized: () => void; children: ReactNode }) {
  const [hosts, setHosts] = useState<HostEntry[]>([LOCAL_ENTRY]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/hosts");
      if (res.status === 401) return onUnauthorized();
      if (res.ok) {
        setHosts((await res.json()) as HostEntry[]);
        setLoaded(true);
      }
    } catch {
      /* Netz weg: alte Liste bleibt */
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const value = useMemo(() => ({ hosts, loaded, reload }), [hosts, loaded, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
