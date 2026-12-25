import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { call, errorText } from "./api";
import { t } from "./i18n";

export interface Session {
  id: number;
  /** „pi“ für diesen Pi, sonst die Host-Nummer als Text. */
  hostId: string;
  /** tmux-Name: die Kennung der Session. */
  name: string;
  /** Anzeigename nur in der App (null = tmux-Name). */
  displayName: string | null;
  folder: string;
  autostart: boolean;
  resume: boolean;
  /** „unbekannt“: der Host ist nicht erreichbar. */
  status: "läuft" | "beendet" | "unbekannt";
}

/** Name, wie die App die Session zeigt. */
export const sessionLabel = (s: { name: string; displayName: string | null }) => s.displayName ?? s.name;

interface SessionsApi {
  sessions: Session[];
  loaded: boolean;
  error: string;
  clearError: () => void;
  /** Führt eine Aktion aus und lädt die Liste neu. true bei Erfolg. */
  act: (method: string, url: string) => Promise<boolean>;
  /** Legt eine Session an und gibt sie zurück (null bei Fehler). */
  create: (body: {
    name: string;
    folder?: string;
    autostart: boolean;
    resume: boolean;
    hostId?: string;
    continueExisting?: boolean;
    folderMustExist?: boolean;
  }) => Promise<Session | null>;
  remove: (id: number) => Promise<boolean>;
  /** Setzt den Anzeigename (null = zurücksetzen). true bei Erfolg. */
  rename: (id: number, displayName: string | null) => Promise<boolean>;
}

const Ctx = createContext<SessionsApi | null>(null);

export function useSessions(): SessionsApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useSessions needs the SessionsProvider");
  return api;
}

const POLL_MS = 5000;

// Eine gemeinsame Sessionliste für Dashboard, Terminal-Seitenleiste und Kennzahlen.
export function SessionsProvider({ onUnauthorized, children }: { onUnauthorized: () => void; children: ReactNode }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  // Bricht die Verbindung ab, wirft fetch: dann eine Meldung statt einer unbehandelten Ablehnung (sonst bliebe etwa
  // der Knopf „Anlegen“ gesperrt). undefined = keine Verbindung.
  const callOrOffline = useCallback(async (send: () => Promise<Response>): Promise<Response | undefined> => {
    try {
      return await send();
    } catch {
      setError(t("app.noConnection"));
      return undefined;
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const res = await call("GET", "/api/sessions");
      if (res.status === 401) return unauthorized.current();
      if (res.ok) {
        setSessions((await res.json()) as Session[]);
        setLoaded(true);
      }
    } catch {
      /* Netz kurz weg: beim nächsten Durchlauf erneut versuchen */
    }
  }, []);

  useEffect(() => {
    void reload();
    // Im Hintergrund nicht abfragen (schont Akku und den Pi).
    const t = setInterval(() => {
      if (!document.hidden) void reload();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  const act = useCallback(
    async (method: string, url: string) => {
      setError("");
      const res = await callOrOffline(() => call(method, url));
      if (!res) return false;
      if (res.status === 401) {
        unauthorized.current();
        return false;
      }
      if (!res.ok) setError(await errorText(res));
      await reload();
      return res.ok;
    },
    [reload, callOrOffline],
  );

  const create = useCallback<SessionsApi["create"]>(
    async (body) => {
      setError("");
      const res = await callOrOffline(() => call("POST", "/api/sessions", body));
      if (!res) return null;
      if (res.status === 401) {
        unauthorized.current();
        return null;
      }
      if (!res.ok) {
        setError(await errorText(res));
        return null;
      }
      const created = (await res.json()) as Session;
      await reload();
      return created;
    },
    [reload, callOrOffline],
  );

  const remove = useCallback(
    async (id: number) => {
      const ok = await act("DELETE", `/api/sessions/${id}`);
      // Wurde gerade das geöffnete Terminal gelöscht, zurück zum Dashboard.
      if (ok && window.location.hash === `#/terminal/${id}`) window.location.hash = "#/hosts";
      return ok;
    },
    [act],
  );

  const rename = useCallback(
    async (id: number, displayName: string | null) => {
      setError("");
      const res = await callOrOffline(() => call("PATCH", `/api/sessions/${id}`, { displayName }));
      if (!res) return false;
      if (res.status === 401) {
        unauthorized.current();
        return false;
      }
      if (!res.ok) setError(await errorText(res));
      await reload();
      return res.ok;
    },
    [reload, callOrOffline],
  );

  const value = useMemo<SessionsApi>(
    () => ({ sessions, loaded, error, clearError: () => setError(""), act, create, remove, rename }),
    [sessions, loaded, error, act, create, remove, rename],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
