import { useEffect, useState } from "react";

export interface VersionInfo {
  version: string;
  commit: string;
  builtAt: string;
}

// Wird beim Build von Vite eingesetzt (siehe vite.config.ts); das ist die Version dieses geladenen Frontends.
declare const __APP_VERSION__: VersionInfo;
export const APP_VERSION: VersionInfo = typeof __APP_VERSION__ === "undefined" ? { version: "dev", commit: "dev", builtAt: "" } : __APP_VERSION__;

// Ob der Server eine andere Version als das geladene Frontend hat (nach einem Deploy bei offenem Tab).
// Unbekannte Stände („dev“, „unknown“) lösen nie einen Hinweis aus.
export function isNewer(server: VersionInfo | null, client: VersionInfo = APP_VERSION): boolean {
  if (!server) return false;
  const known = (c: string) => c !== "" && c !== "dev" && c !== "unknown";
  return known(server.commit) && known(client.commit) && server.commit !== client.commit;
}

const POLL_MS = 10 * 60 * 1000;

// Fragt die Version des Servers beim Start, beim Wechsel zurück in den Tab und alle 10 Minuten (nur bei sichtbarem Tab).
export function useServerVersion(): VersionInfo | null {
  const [info, setInfo] = useState<VersionInfo | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/version");
        if (res.ok && alive) setInfo((await res.json()) as VersionInfo);
      } catch {
        /* Netz kurz weg: beim nächsten Durchlauf erneut versuchen */
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return info;
}
