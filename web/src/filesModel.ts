/** Reine Hilfsfunktionen des Datei-Explorers (ohne DOM). Pfade sind relativ zum Projektordner, die Wurzel ist "". */

import type { Key } from "./i18n";
import { LOCAL_HOST } from "./router";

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

/** Wo der Datei-Explorer geht. Fremdhosts kommen später dazu: dann entfällt nur die Zeile mit `remoteSoon`. */
export function filesAvailable(s: { hostId: string; status: string }): { ok: true } | { ok: false; reason: Key } {
  if (s.status === "unbekannt") return { ok: false, reason: "files.hostUnavailable" };
  if (s.hostId !== LOCAL_HOST.id) return { ok: false, reason: "files.remoteSoon" };
  return { ok: true };
}

/** Ein einzelner Name, kein Pfad (sonst würde Umbenennen verschieben). Die übrigen Regeln prüft der Server. */
export function isPlainName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\]/.test(name);
}

// Auswahl (Namen im geöffneten Ordner)

export function toggleSelected(selected: ReadonlySet<string>, name: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(name)) next.add(name);
  return next;
}

/** Alle auswählen; sind schon alle ausgewählt, keinen. */
export function toggleAll(selected: ReadonlySet<string>, entries: FileEntry[]): Set<string> {
  return entries.every((e) => selected.has(e.name)) ? new Set() : new Set(entries.map((e) => e.name));
}

/** Nach dem Neuladen: Namen vergessen, die es nicht mehr gibt. */
export function pruneSelection(selected: ReadonlySet<string>, entries: FileEntry[]): Set<string> {
  return new Set(entries.map((e) => e.name).filter((n) => selected.has(n)));
}

/** Adresse des ZIP-Downloads oder null, wenn die Auswahl für eine Anfrage zu groß ist. */
export function archiveRequest(sessionId: number, paths: string[]): string | null {
  if (paths.length > MAX_ARCHIVE_ENTRIES) return null;
  const url = archiveUrl(sessionId, paths);
  return archiveUrlFits(url) ? url : null;
}

/** Ziel gültig für alle Einträge, und keiner liegt schon dort. */
export function canMoveAllInto(sources: string[], targetDir: string): boolean {
  return sources.every((s) => canMoveInto(s, targetDir) && parentPath(s) !== targetDir);
}

export function nameSummary(names: string[], max = 5): { shown: string[]; more: number } {
  return { shown: names.slice(0, max), more: Math.max(0, names.length - max) };
}

export function chunked<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Warteschlange der Uploads (Zustandsautomat; die Übertragung selbst startet `useUploads`)

export const MAX_PARALLEL_UPLOADS = 2;

export type UploadStatus = "queued" | "uploading" | "conflict" | "done" | "failed" | "aborted" | "skipped";
export type UploadItem = {
  id: number;
  dir: string;
  /** Zielname; weicht nach einem Namenskonflikt von `file.name` ab. */
  name: string;
  file: File;
  status: UploadStatus;
  /** 0 bis 1 */
  progress: number;
  overwrite: boolean;
  /** Fehlertext des Servers; null bei einem Netzwerkfehler. */
  message: string | null;
};
export type UploadQueue = { nextId: number; items: UploadItem[] };
export type UploadOutcome = { status: "done" | "aborted" | "conflict" } | { status: "failed"; message: string | null };

export type QueueAction =
  | { type: "add"; dir: string; files: File[]; existing: string[] }
  | { type: "start" | "cancel" | "retry" | "overwrite" | "skip"; id: number }
  | { type: "progress"; id: number; progress: number }
  | { type: "finish"; id: number; outcome: UploadOutcome }
  | { type: "rename"; id: number; name: string }
  | { type: "clear" };

export const EMPTY_QUEUE: UploadQueue = { nextId: 1, items: [] };

const isOpen = (i: UploadItem) => i.status === "queued" || i.status === "uploading" || i.status === "conflict";

const isSettled = (i: UploadItem) => i.status === "done" || i.status === "skipped";

/** Neuer Zustand eines Eintrags; eine Aktion, die gerade nicht passt, ändert nichts. */
function step(item: UploadItem, action: Exclude<QueueAction, { type: "add" | "clear" }>): UploadItem {
  const { status } = item;
  switch (action.type) {
    case "start":
      return status === "queued" ? { ...item, status: "uploading", progress: 0 } : item;
    case "progress":
      return status === "uploading" ? { ...item, progress: action.progress } : item;
    case "finish": {
      if (status !== "uploading") return item;
      const { outcome } = action;
      return {
        ...item,
        status: outcome.status,
        progress: outcome.status === "done" ? 1 : item.progress,
        message: outcome.status === "failed" ? outcome.message : null,
      };
    }
    case "cancel":
      // Eine laufende Übertragung meldet ihr Ende selbst über „finish“.
      return status === "queued" || status === "conflict" ? { ...item, status: "aborted" } : item;
    case "retry":
      return status === "failed" || status === "aborted" ? { ...item, status: "queued", progress: 0, message: null } : item;
    case "overwrite":
      return status === "conflict" ? { ...item, status: "queued", overwrite: true } : item;
    case "rename":
      return status === "conflict" ? { ...item, status: "queued", name: action.name } : item;
    case "skip":
      return status === "conflict" ? { ...item, status: "skipped" } : item;
  }
}

export function queueReducer(queue: UploadQueue, action: QueueAction): UploadQueue {
  if (action.type === "clear") return { ...queue, items: queue.items.filter(isOpen) };
  if (action.type === "add") {
    const existing = new Set(action.existing);
    const added = action.files.map(
      (file, i): UploadItem => ({
        id: queue.nextId + i,
        dir: action.dir,
        name: file.name,
        file,
        status: existing.has(file.name) ? "conflict" : "queued",
        progress: 0,
        overwrite: false,
        message: null,
      }),
    );
    return { nextId: queue.nextId + added.length, items: [...queue.items.filter((i) => !isSettled(i)), ...added] };
  }
  return { ...queue, items: queue.items.map((i) => (i.id === action.id ? step(i, action) : i)) };
}

/** Die nächsten Einträge, für die gerade ein Platz frei ist. */
export function startable(queue: UploadQueue): UploadItem[] {
  const running = queue.items.filter((i) => i.status === "uploading").length;
  return queue.items.filter((i) => i.status === "queued").slice(0, Math.max(0, MAX_PARALLEL_UPLOADS - running));
}

/** Unerledigtes zuerst, damit Fortschritt und Fehler nicht unter fertigen Einträgen verschwinden. */
export function uploadsForDisplay(queue: UploadQueue): UploadItem[] {
  return [...queue.items.filter((i) => !isSettled(i)), ...queue.items.filter(isSettled)];
}

export function activeUploads(queue: UploadQueue): number {
  return queue.items.filter(isOpen).length;
}

/** Vergebene Namen eines Ordners: aus der Liste und aus offenen oder fertigen Uploads dorthin. */
export function takenNames(queue: UploadQueue, dir: string, entries: FileEntry[]): Set<string> {
  const queued = queue.items.filter((i) => i.dir === dir && (isOpen(i) || i.status === "done"));
  return new Set([...entries.map((e) => e.name), ...queued.map((i) => i.name)]);
}

/** Kann die Datei trotz dieses Endes gespeichert sein? Kurz vor 100 % kommt ein Abbruch beim Server zu spät an. */
export function mayHaveStored(outcome: UploadOutcome): boolean {
  return outcome.status === "done" || outcome.status === "aborted" || (outcome.status === "failed" && outcome.message === null);
}

/** Deutet das Ergebnis von `uploadFile`: Abbruch durch die Person ist kein Fehler, ohne Status war das Netz weg. */
export function uploadOutcome(
  result: { ok: true } | { ok: false; message: string; code?: string; status?: number },
  aborted: boolean,
  overwrite: boolean,
): UploadOutcome {
  if (result.ok) return { status: "done" };
  if (aborted) return { status: "aborted" };
  if (result.code === "files.exists" && !overwrite) return { status: "conflict" };
  return { status: "failed", message: result.status === undefined ? null : result.message };
}

// Verlauf des Blatts (Zurück-Taste). Das Blatt legt einen Eintrag für den Projektordner an und je Unterordner einen
// weiteren; der Stapel entspricht also immer dem Pfad, und die Tiefe muss niemand mitzählen.

/** `history.state` eines Eintrags; `sheet` ist die Kennung eines einmal geöffneten Blatts. */
export type SheetEntry = { filesSheet: true; sheet: string; path: string };

export function sheetEntry(sheet: string, path: string): SheetEntry {
  return { filesSheet: true, sheet, path };
}

/** Zahl der Einträge, die das Blatt in diesem Ordner angelegt hat. */
export function sheetDepth(path: string): number {
  return crumbs(path).length;
}

function readSheetEntry(state: unknown): SheetEntry | null {
  const s = state as Partial<SheetEntry> | null | undefined;
  return s?.filesSheet === true && typeof s.sheet === "string" && typeof s.path === "string" ? (s as SheetEntry) : null;
}

export type PopResult =
  | { action: "ignore" | "close" }
  | { action: "show"; path: string }
  /** `back`: Schritte im Verlauf, die zum bisherigen Eintrag zurückführen (bei „confirm“ nur, wenn verneint wird). */
  | { action: "stay" | "dismiss" | "confirm"; back: number };

/**
 * Was nach Zurück oder Vorwärts geschieht; der Browser steht dann schon auf dem Eintrag `popped`. Die Rückkehr zum
 * eigenen Eintrag ist wirkungslos, das eigene `history.go` braucht darum keine Sperre.
 */
export function onPop(
  current: { sheet: string; path: string },
  popped: unknown,
  now: { busy: boolean; dialog: boolean; uploads: boolean },
): PopResult {
  const entry = readSheetEntry(popped);
  const own = entry?.sheet === current.sheet ? entry : null;
  if (own?.path === current.path) return { action: "ignore" };
  const back = sheetDepth(current.path) - (own ? sheetDepth(own.path) : 0);
  if (now.busy) return { action: "stay", back };
  // Eine Rückfrage gilt für den Ordner, in dem sie gestellt wurde: erst schließen, dann erst weiter zurück.
  if (now.dialog) return { action: "dismiss", back };
  if (own) return { action: "show", path: own.path };
  return now.uploads ? { action: "confirm", back } : { action: "close" };
}

/** Schritte zurück aus einem Eintrag, dessen Blatt nicht (mehr) offen ist, z. B. nach dem Neuladen; sonst 0. */
export function staleSteps(state: unknown, openSheet: string | null): number {
  const entry = readSheetEntry(state);
  return entry && entry.sheet !== openSheet ? sheetDepth(entry.path) : 0;
}
