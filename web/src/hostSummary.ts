import type { HostCheck } from "./Host";
import type { Key } from "./i18n";

// Rechnet die Prüfung eines Hosts in die Angaben der Dashboard-Zeile um (reine Funktionen, ohne Oberfläche).

export type Chip = { kind: "claude" | "docker"; value: string; dim: boolean; labelKey: Key; count?: number };

export interface HostFacts {
  /** Prüfung des Hosts: undefined = läuft noch, null = fehlgeschlagen (Netz). */
  check: HostCheck | null | undefined;
  /** Laufende Container; undefined = nicht abgefragt oder Abfrage fehlgeschlagen. */
  containersRunning?: number;
  /** Laufende Claude Code Sessions dieses Hosts laut Sessionliste; undefined = Stand unbekannt (Liste fehlt noch oder Host antwortet nicht). */
  sessionsRunning?: number;
  /** Auf diesem Host gibt es keine Claude Code Sessions: kein Zähler dafür. */
  noSessions?: boolean;
}

/** Zählchen hinter dem Titel. Leer, solange die Prüfung läuft. */
export function chipsFor(f: HostFacts): Chip[] {
  const c = f.check;
  if (c === undefined) return [];
  if (c === null || c.connection !== "ok") {
    const unknown: Chip[] = [
      { kind: "claude", value: "?", dim: true, labelKey: "hostsScreen.unknownState" },
      { kind: "docker", value: "?", dim: true, labelKey: "hostsScreen.unknownState" },
    ];
    return f.noSessions ? unknown.slice(1) : unknown;
  }
  const chips: Chip[] = [];
  chips.push(
    !c.claude.installed
      ? { kind: "claude", value: "–", dim: true, labelKey: "hostsScreen.claude.missing" }
      : f.sessionsRunning === undefined
        ? { kind: "claude", value: "?", dim: true, labelKey: "hostsScreen.unknownState" }
        : { kind: "claude", value: String(f.sessionsRunning), dim: false, labelKey: f.sessionsRunning === 1 ? "hostsScreen.claude.running.one" : "hostsScreen.claude.running.other", count: f.sessionsRunning },
  );
  if (c.docker.installed && c.docker.usable) {
    chips.push(
      f.containersRunning === undefined
        ? { kind: "docker", value: "?", dim: true, labelKey: "hostsScreen.unknownState" }
        : { kind: "docker", value: String(f.containersRunning), dim: false, labelKey: f.containersRunning === 1 ? "hostsScreen.docker.running.one" : "hostsScreen.docker.running.other", count: f.containersRunning },
    );
  }
  return f.noSessions ? chips.filter((x) => x.kind !== "claude") : chips;
}

/** Arbeitsspeicher in ganzen GB (mindestens 1). */
export const memGb = (memMb: number) => Math.max(1, Math.round(memMb / 1024));
