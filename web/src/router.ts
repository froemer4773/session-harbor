import { useMemo, useSyncExternalStore } from "react";

// Bildschirme haben eigene Adressen nach dem "#": Zurück-Taste und Neuladen bleiben im selben Bildschirm.
export type HostTab = "sessions" | "shell" | "details" | "docker" | "sicherung" | "neu";

export type Route =
  | { name: "hosts"; add?: boolean }
  | { name: "host"; id: string; tab: HostTab }
  | { name: "terminal"; id: number | null }
  | { name: "einstellungen" }
  | { name: "profil" };

// Heute gibt es genau einen Host (diesen Pi). Die Oberfläche kennt schon Hosts mit ID, der Server noch nicht.
export const LOCAL_HOST = { id: "pi", name: "Raspberry Pi" };

const HOST_TABS: HostTab[] = ["sessions", "shell", "details", "docker", "sicherung", "neu"];

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  switch (parts[0]) {
    case "hosts": {
      if (parts[1] === undefined) return { name: "hosts" };
      if (parts[1] === "neu") return { name: "hosts", add: true };
      const tab = HOST_TABS.find((t) => t === parts[2]) ?? "sessions";
      return { name: "host", id: parts[1], tab };
    }
    case "terminal": {
      const id = parts[1] !== undefined && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null;
      return { name: "terminal", id };
    }
    case "neu": // alte Adresse
      return { name: "host", id: LOCAL_HOST.id, tab: "neu" };
    case "einstellungen":
      return { name: "einstellungen" };
    case "profil":
      return { name: "profil" };
    default:
      return { name: "hosts" };
  }
}

export const terminalHref = (id: number | null) => (id === null ? "#/terminal" : `#/terminal/${id}`);
export const hostHref = (id: string, tab: HostTab = "sessions") =>
  tab === "sessions" ? `#/hosts/${id}` : `#/hosts/${id}/${tab}`;

function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  return useMemo(() => parseHash(hash), [hash]);
}

export function goto(href: string) {
  window.location.hash = href;
}

const DESKTOP_QUERY = "(min-width: 900px)";

function subscribeDesktop(cb: () => void) {
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

// Ab 900 px stehen Liste und Terminal nebeneinander, darunter gibt es getrennte Bildschirme.
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeDesktop, () => window.matchMedia(DESKTOP_QUERY).matches);
}

// Startseite eines Hosts: der erste verfügbare Reiter (Sessions, sonst Shell); HostScreen wählt ihn.
export const hostHome = (h: { id: string }) => hostHref(h.id);
