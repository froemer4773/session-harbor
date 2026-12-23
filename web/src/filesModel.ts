/** Reine Hilfsfunktionen des Datei-Explorers (ohne DOM). Pfade sind relativ zum Projektordner, die Wurzel ist "". */

export type FileEntry = { name: string; type: "file" | "dir" | "link" | "other"; size: number; mtime: number };

/** Der Server erlaubt höchstens so viele Einträge je Archiv- oder Löschanfrage. */
export const MAX_ARCHIVE_ENTRIES = 100;
/** Obergrenze der Archiv-Adresse: Header-Grenzen von Node und Proxy liegen bei etwa 8 KB. */
export const ARCHIVE_URL_MAX = 7000;

export function joinPath(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`;
}

export function parentPath(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

/** Brotkrumen von der Wurzel (Label leer, die Oberfläche setzt den Namen) bis zum Pfad. */
export function crumbs(p: string): { label: string; path: string }[] {
  const out = [{ label: "", path: "" }];
  let acc = "";
  for (const part of p.split("/").filter((s) => s !== "")) {
    acc = joinPath(acc, part);
    out.push({ label: part, path: acc });
  }
  return out;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** `a.txt` → `a (2).txt`, `a` → `a (2)`, `.env` → `.env (2)`; zählt hoch, bis der Name frei ist. */
export function nextFreeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function conflicts(names: string[], existing: FileEntry[]): string[] {
  const have = new Set(existing.map((e) => e.name));
  return names.filter((n) => have.has(n));
}

/** Ein Eintrag darf nicht in sich selbst oder einen eigenen Unterordner verschoben werden. */
export function canMoveInto(source: string, targetDir: string): boolean {
  return targetDir !== source && !targetDir.startsWith(source + "/");
}

export function downloadUrl(sessionId: number, path: string): string {
  return `/api/sessions/${sessionId}/files/download?path=${encodeURIComponent(path)}`;
}

export function archiveUrl(sessionId: number, paths: string[]): string {
  return `/api/sessions/${sessionId}/files/archive?${paths.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`;
}

export function archiveUrlFits(url: string): boolean {
  return url.length <= ARCHIVE_URL_MAX;
}
