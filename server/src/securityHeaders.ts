import type { FastifyInstance } from "fastify";

export type CspMode = "enforce" | "report-only" | "off";

/** Nur `report-only` und `off` schalten etwas ab; alles andere (auch leer, unbekannt) bleibt streng. */
export function cspMode(value: string | undefined): CspMode {
  return value === "report-only" || value === "off" ? value : "enforce";
}

// Die App lädt nur eigene Dateien (Schriften sind im Bundle). Stile bleiben mit 'unsafe-inline' erlaubt, weil xterm.js
// zur Laufzeit Style-Elemente anlegt; Skripte sind streng auf 'self' beschränkt (das schützt vor eingeschleustem Code).
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Setzt Sicherheits-Kopfzeilen auf jede Antwort (auch Fehler und Dateien). Was eine Route selbst gesetzt hat, bleibt
 * unverändert. Alles unter /api/ ist `no-store`: angemeldete JSON-Antworten gehören in keinen Zwischenspeicher.
 */
export function registerSecurityHeaders(app: FastifyInstance, mode: CspMode): void {
  app.addHook("onSend", async (req, reply, payload) => {
    const set = (name: string, value: string) => {
      if (reply.getHeader(name) === undefined) reply.header(name, value);
    };
    set("x-content-type-options", "nosniff");
    set("x-frame-options", "DENY");
    set("referrer-policy", "no-referrer");
    if (req.url.startsWith("/api/")) set("cache-control", "no-store");
    if (mode === "enforce") set("content-security-policy", CSP);
    else if (mode === "report-only") set("content-security-policy-report-only", CSP);
    return payload;
  });
}
