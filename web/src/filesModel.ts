/** Reine Hilfsfunktionen des Datei-Explorers (ohne DOM). Pfade sind relativ zum Projektordner, die Wurzel ist "". */

import type { Key } from "./i18n";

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

/** `base`: Datei-Adresse einer Session oder eines Hosts (`/api/…/files`). */
export function downloadUrl(base: string, path: string): string {
  return `${base}/download?path=${encodeURIComponent(path)}`;
}

export function archiveUrl(base: string, paths: string[]): string {
  return `${base}/archive?${paths.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`;
}

export function archiveUrlFits(url: string): boolean {
  return url.length <= ARCHIVE_URL_MAX;
}

/** Wo der Datei-Explorer geht: auf diesem Pi und auf Fremdhosts, solange der Host erreichbar ist (Status nicht „unbekannt“). */
export function filesAvailable(s: { hostId: string; status: string }): { ok: true } | { ok: false; reason: Key } {
  if (s.status === "unbekannt") return { ok: false, reason: "files.hostUnavailable" };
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
export function archiveRequest(base: string, paths: string[]): string | null {
  if (paths.length > MAX_ARCHIVE_ENTRIES) return null;
  const url = archiveUrl(base, paths);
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
export type UploadOutcome = { status: "done" | "aborted" | "conflict" | "queued" } | { status: "failed"; message: string | null };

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
        progress: outcome.status === "done" ? 1 : outcome.status === "queued" ? 0 : item.progress,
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
export function startable(queue: UploadQueue, held = false): UploadItem[] {
  if (held) return [];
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
  // Die Bestätigung lief ab: Der Eintrag wartet, bis die Person sie erneuert hat.
  if (result.code === "common.reauth") return { status: "queued" };
  if (result.code === "files.exists" && !overwrite) return { status: "conflict" };
  return { status: "failed", message: result.status === undefined ? null : result.message };
}

/** Die Antwort mit dem Startordner kann spät kommen: nicht mehr springen, wenn die Person schon etwas getan hat. */
export function jumpToStart(now: { alive: boolean; dir: string; dialog: boolean }): boolean {
  return now.alive && now.dir === "" && !now.dialog;
}

// Verlauf des Blatts (Zurück-Taste). Das Blatt legt einen Eintrag für den Projektordner an und je Unterordner einen
// weiteren; der Stapel entspricht also immer dem Pfad. `history.go` wirkt erst später (`popstate`). Bis dahin steht
// der Browser woanders als das Blatt, und jeder weitere Schritt wartet, statt vom alten Stand aus zu rechnen.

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

export type SheetNav = {
  sheet: string;
  /** Ordner, den das Blatt zeigt. */
  path: string;
  /** Eintrag, auf dem der Browser zuletzt stand; null: vor dem Blatt. */
  at: string | null;
  /** Ziel eines eigenen Sprungs, der noch nicht angekommen ist, sonst null. */
  target: string | null;
};
/** Neuer Stand und was der Browser dafür tun soll: Einträge anlegen oder springen (0 = nichts). */
export type NavStep = { nav: SheetNav; push: string[]; go: number };
export type NavPop = NavStep & {
  /** Bei „confirm“ gilt `go` nur, wenn die Person verneint. */
  action: "ignore" | "show" | "close" | "confirm" | "stay" | "dismiss";
};

/** Stand gleich nach dem Öffnen; den ersten Eintrag legt der Aufrufer an. */
export function openNav(sheet: string): SheetNav {
  return { sheet, path: "", at: "", target: null };
}

/** Führt den Browser zum gezeigten Ordner: erst hoch bis zum gemeinsamen Ordner, dann Eintrag für Eintrag hinunter. */
function follow(nav: SheetNav): NavStep {
  if (nav.target !== null || nav.at === null || nav.at === nav.path) return { nav, push: [], go: 0 };
  const from = crumbs(nav.at).map((c) => c.path);
  const to = crumbs(nav.path).map((c) => c.path);
  const common = from.filter((p) => to.includes(p)).length;
  if (common < from.length) return { nav: { ...nav, target: from[common - 1]! }, push: [], go: common - from.length };
  return { nav: { ...nav, at: nav.path }, push: to.slice(common), go: 0 };
}

/** Öffnet einen Ordner. Ist noch ein Sprung unterwegs, folgt der Verlauf erst nach dessen Ankunft. */
export function navTo(nav: SheetNav, path: string): NavStep {
  return follow({ ...nav, path });
}

/** Was nach `popstate` geschieht; der Browser steht dann schon auf dem Eintrag `popped`. */
export function navPop(nav: SheetNav, popped: unknown, now: { busy: boolean; dialog: boolean; uploads: boolean }): NavPop {
  const entry = readSheetEntry(popped);
  const at = entry?.sheet === nav.sheet ? entry.path : null;
  const arrived: SheetNav = { ...nav, at, target: null };
  // Eigener Sprung angekommen (oder schon dort): kein Zurück der Person.
  if (at !== null && (at === nav.target || at === nav.path)) return { ...follow(arrived), action: "ignore" };

  const back: NavStep = { nav: { ...arrived, target: nav.path }, push: [], go: sheetDepth(nav.path) - (at === null ? 0 : sheetDepth(at)) };
  if (now.busy) return { ...back, action: "stay" };
  // Eine Rückfrage gilt für den Ordner, in dem sie gestellt wurde: erst schließen, dann erst weiter zurück.
  if (now.dialog) return { ...back, action: "dismiss" };
  if (at !== null) return { nav: { ...arrived, path: at }, push: [], go: 0, action: "show" };
  return now.uploads ? { ...back, action: "confirm" } : { nav: arrived, push: [], go: 0, action: "close" };
}

/**
 * Schritte, mit denen ein geschlossenes Blatt seine Einträge verlässt. Ist noch ein Sprung unterwegs: 0, dann räumt
 * dessen `popstate` auf (`staleSteps`), wenn feststeht, wo der Browser angekommen ist.
 */
export function closeSteps(nav: SheetNav, state: unknown): number {
  return nav.target === null ? staleSteps(state, null) : 0;
}

/** Schritte zurück aus einem Eintrag, dessen Blatt nicht (mehr) offen ist, z. B. nach dem Neuladen; sonst 0. */
export function staleSteps(state: unknown, openSheet: string | null): number {
  const entry = readSheetEntry(state);
  return entry && entry.sheet !== openSheet ? sheetDepth(entry.path) : 0;
}

/** Der Hinweis zum ZIP-Download gilt nur für Sessions auf einem anderen Host als dem lokalen Pi. */
export function showsZipHint(sessionHostId: string, localHostId: string): boolean {
  return sessionHostId !== localHostId;
}
