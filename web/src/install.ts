import { useSyncExternalStore } from "react";

// Das Ereignis, mit dem Chrome (Desktop und Android) die Installation als App anbietet. Es ist (noch) nicht in lib.dom.
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallState = "available" | "installed" | "none";

// Merkt sich das Installationsangebot des Browsers. Es wird früh gefeuert, oft bevor die Einstellungen offen sind,
// deshalb lauscht das Modul schon beim Laden der App.
export function createInstaller(target: EventTarget) {
  let offer: BeforeInstallPromptEvent | null = null;
  let installed = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  target.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // kein automatisches Mini-Banner, die Einstellungen bieten es an
    offer = e as BeforeInstallPromptEvent;
    notify();
  });
  target.addEventListener("appinstalled", () => {
    offer = null;
    installed = true;
    notify();
  });

  return {
    state: (): InstallState => (installed ? "installed" : offer ? "available" : "none"),
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** Öffnet den Installationsdialog des Browsers. Gibt zurück, was die Person gewählt hat. */
    async install(): Promise<"accepted" | "dismissed" | "unavailable"> {
      if (!offer) return "unavailable";
      const e = offer;
      offer = null; // das Ereignis lässt sich nur einmal nutzen
      notify();
      await e.prompt();
      return (await e.userChoice).outcome;
    },
  };
}

const installer = typeof window === "undefined" ? null : createInstaller(window);

// Läuft die Seite schon als installierte App (eigenes Fenster bzw. Startbildschirm)?
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

export function useInstall(): { state: InstallState; install: () => Promise<"accepted" | "dismissed" | "unavailable"> } {
  const state = useSyncExternalStore(
    (l) => installer?.subscribe(l) ?? (() => {}),
    () => (isStandalone() ? "installed" : (installer?.state() ?? "none")),
    () => "none" as InstallState,
  );
  return { state, install: () => installer?.install() ?? Promise.resolve("unavailable" as const) };
}
