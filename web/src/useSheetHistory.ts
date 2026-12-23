import { useEffect, useRef } from "react";
import { onPop, sheetDepth, sheetEntry, staleSteps } from "./filesModel";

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
  path: string;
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

/** Gibt die Funktion zurück, die einen anderen Ordner öffnet. Beim Entfernen räumt der Hook seine Einträge weg. */
export function useSheetHistory(options: Options): (path: string) => void {
  const latest = useRef(options);
  latest.current = options;
  const sheet = useRef("");

  useEffect(() => {
    if (sheet.current === "") {
      // Kein crypto.randomUUID: Das gibt es ohne HTTPS nicht.
      sheet.current = `${Date.now()}-${Math.random()}`;
      history.pushState(sheetEntry(sheet.current, ""), "");
    }
    openSheet = sheet.current;
    const url = location.href;
    const popped = (e: PopStateEvent) => {
      if (location.href !== url) return; // andere Seite: Das Blatt verschwindet mit ihr
      const o = latest.current;
      const result = onPop({ sheet: sheet.current, path: o.path }, e.state, o);
      switch (result.action) {
        case "show":
          return o.onShow(result.path);
        case "close":
          return void o.onClose();
        case "confirm":
          if (!o.onClose()) history.go(result.back);
          return;
        case "dismiss":
          o.onDismiss();
          return history.go(result.back);
        case "stay":
          return history.go(result.back);
      }
    };
    window.addEventListener("popstate", popped);
    return () => {
      window.removeEventListener("popstate", popped);
      openSheet = null;
      // Erst danach: Im Strict Mode hängt React den Effekt sofort wieder ein, dann ist das Blatt noch offen.
      setTimeout(leaveStaleEntry);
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
    const steps = sheetDepth(path) - sheetDepth(options.path);
    // Aufwärts über den Verlauf, `popstate` zeigt dann den Ordner; so führt Zurück nie wieder nach unten.
    if (steps < 0) return history.go(steps);
    history.pushState(sheetEntry(sheet.current, path), "");
    options.onShow(path);
  };
}
