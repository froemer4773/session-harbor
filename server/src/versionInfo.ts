import { readFileSync } from "node:fs";
import path from "node:path";

export interface VersionInfo {
  version: string;
  commit: string;
  builtAt: string;
}

const UNKNOWN: VersionInfo = { version: "dev", commit: "unknown", builtAt: "" };

// Liest die beim Build geschriebene version.json (siehe scripts/version.mjs). Fehlt sie oder ist sie kaputt,
// gilt „dev“: die App läuft trotzdem, die Anzeige sagt nur, dass die Version unbekannt ist.
export function readVersionInfo(root: string): VersionInfo {
  try {
    const raw = JSON.parse(readFileSync(path.join(root, "version.json"), "utf8")) as Partial<VersionInfo>;
    if (typeof raw.version !== "string" || typeof raw.commit !== "string") return UNKNOWN;
    return { version: raw.version, commit: raw.commit, builtAt: typeof raw.builtAt === "string" ? raw.builtAt : "" };
  } catch {
    return UNKNOWN;
  }
}
