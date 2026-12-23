import { useEffect, useRef } from "react";
import { closeSteps, navPop, navTo, openNav, sheetEntry, staleSteps, type NavStep, type SheetNav } from "./filesModel";

// Zurück-Taste im Datei-Explorer. Die Adresse bleibt immer gleich, der Router (hashchange) merkt davon nichts.

/** Kennung des offenen Blatts. */
let openSheet: string | null = null;

function leaveStaleEntry(): void {
  const steps = staleSteps(history.state, openSheet);
  if (steps > 0) history.go(-steps);
}

/**
 * Einmal beim Start der App: Einträge eines Blatts, das nicht mehr offen ist (Seite neu geladen, Vorwärts-Taste nach
 * dem Schließen), sonst wäre Zurück dort scheinbar wirkungslos.
 */
export function guardSheetHistory(): void {
  leaveStaleEntry();
  window.addEventListener("popstate", leaveStaleEntry);
}

type Options = {
  /** Löschen, Verschieben oder Ähnliches läuft. */
  busy: boolean;
  /** Eine Rückfrage ist offen. */
  dialog: boolean;
  uploads: boolean;
  onShow: (path: string) => void;
  onDismiss: () => void;
  /** Fragt bei offenen Uploads nach; false: Das Blatt bleibt offen. */
  onClose: () => boolean;
};

/** Führt aus, was das Modell entschieden hat. */
function apply({ nav, push, go }: NavStep): void {
  for (const path of push) history.pushState(sheetEntry(nav.sheet, path), "");
  if (go !== 0) history.go(go);
}

/** Gibt die Funktion zurück, die einen Ordner öffnet (false: schon offen). Beim Entfernen räumt der Hook seine Einträge weg. */
export function useSheetHistory(options: Options): (path: string) => boolean {
  const latest = useRef(options);
  latest.current = options;
  const nav = useRef<SheetNav | null>(null);

  useEffect(() => {
    if (nav.current === null) {
      // Kein crypto.randomUUID: Das gibt es ohne HTTPS nicht.
      nav.current = openNav(`${Date.now()}-${Math.random()}`);
      history.pushState(sheetEntry(nav.current.sheet, ""), "");
    }
    openSheet = nav.current.sheet;
    const url = location.href;
    const popped = (e: PopStateEvent) => {
      if (location.href !== url) return; // andere Seite: Das Blatt verschwindet mit ihr
      const o = latest.current;
      const step = navPop(nav.current!, e.state, o);
      nav.current = step.nav;
      if (step.action === "show") o.onShow(step.nav.path);
      if (step.action === "dismiss") o.onDismiss();
      if ((step.action === "close" || step.action === "confirm") && o.onClose()) return;
      apply(step);
    };
    window.addEventListener("popstate", popped);
    return () => {
      window.removeEventListener("popstate", popped);
      openSheet = null;
      // Erst danach: Im Strict Mode hängt React den Effekt sofort wieder ein, dann ist das Blatt noch offen.
      setTimeout(() => {
        const steps = openSheet === null ? closeSteps(nav.current!, history.state) : 0;
        if (steps > 0) history.go(-steps);
      });
    };
  }, []);

  // Neuladen oder Schließen des Tabs nur aufhalten, solange etwas verloren ginge.
  const active = options.busy || options.uploads;
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);

  return (path) => {
    if (path === nav.current!.path) return false;
    const step = navTo(nav.current!, path);
    nav.current = step.nav;
    apply(step);
    latest.current.onShow(path);
    return true;
  };
}
