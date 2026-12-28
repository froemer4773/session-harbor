import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { deleteEntries, listFiles, makeFolder, onReauthNeeded, renameEntry, startDownload } from "./filesApi";
import { ReauthPrompt } from "./ReauthPrompt";
import {
  MAX_ARCHIVE_ENTRIES,
  activeUploads,
  archiveRequest,
  showsZipHint,
  chunked,
  downloadUrl,
  formatSize,
  joinPath,
  jumpToStart,
  nextFreeName,
  pruneSelection,
  takenNames,
  toggleAll,
  toggleSelected,
  uploadsForDisplay,
  type FileEntry,
  type UploadItem,
  type UploadQueue,
} from "./filesModel";
import { ConflictDialog, Crumbs, DeleteDialog, MoveDialog, NameDialog } from "./FilesDialogs";
import { intlLocale, type Translate } from "./i18n";
import { useT } from "./LanguageContext";
import { Sheet } from "./Sheet";
import { LOCAL_HOST } from "./router";
import { useHosts } from "./useHosts";
import { Session, sessionLabel } from "./useSessions";
import { useSheetHistory } from "./useSheetHistory";
import { useUploads } from "./useUploads";
import { Ico } from "./BtnIcon";

type Listing = { entries: FileEntry[]; skipped: number };
type Open = { kind: "mkdir" } | { kind: "rename" | "move" | "delete"; entries: FileEntry[] };

function metaText(e: FileEntry, t: Translate): string {
  const what = { file: formatSize(e.size), dir: t("files.typeFolder"), link: t("files.typeLink"), other: t("files.typeOther") }[e.type];
  const date = new Date(e.mtime).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
  return `${what} · ${date}`;
}

type Download = {
  /** Adresse, deren Download gerade vorbereitet wird; solange sind alle Download-Knöpfe gesperrt. */
  pending: string | null;
  /** null: Die Auswahl ist für ein ZIP zu groß, stattdessen erscheint ein Hinweis. */
  start: (url: string | null) => void;
};

function ZipButton({ url, download }: { url: string | null; download: Download }) {
  const t = useT();
  return (
    <button className="btn" disabled={download.pending !== null} onClick={() => download.start(url)}>
      <Ico name="zip" />
      {t(url !== null && download.pending === url ? "files.working" : "files.zip")}
    </button>
  );
}

function FileRow({
  entry,
  path,
  base,
  selected,
  onSelect,
  onOpen,
  onAction,
  download,
}: {
  entry: FileEntry;
  path: string;
  base: string;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onAction: (kind: "rename" | "move" | "delete") => void;
  download: Download;
}) {
  const t = useT();
  const [menu, setMenu] = useState(false);
  const { name, type } = entry;
  const label = (
    <>
      <span>{type === "dir" ? `${name}/` : name}</span>
      <small>{metaText(entry, t)}</small>
    </>
  );
  return (
    <li className={selected ? "is-selected" : undefined}>
      <div className="files-row">
        <label className="files-check">
          <input type="checkbox" checked={selected} aria-label={t("files.select", { name })} onChange={onSelect} />
        </label>
        {type === "dir" ? (
          <button className="files-name is-folder" aria-label={t("files.openFolder", { name })} onClick={onOpen}>{label}</button>
        ) : (
          <div className="files-name">{label}</div>
        )}
        {(type === "file" || type === "link") && (
          <button
            className="btn btn-ghost btn-icon"
            disabled={download.pending !== null}
            aria-label={t("files.download", { name })}
            title={t("files.download", { name })}
            onClick={() => download.start(downloadUrl(base, path))}
          >
            <Ico name="download" />
          </button>
        )}
        <button className="btn btn-ghost btn-icon" aria-expanded={menu} aria-label={t("files.moreActions", { name })} onClick={() => setMenu((v) => !v)}>
          <Ico name="more" />
        </button>
      </div>
      {menu && (
        <div className="files-menu">
          {type === "dir" && <ZipButton url={archiveRequest(base, [path])} download={download} />}
          <button className="btn" onClick={() => onAction("rename")}><Ico name="rename" />{t("files.rename")}</button>
          <button className="btn" onClick={() => onAction("move")}><Ico name="move" />{t("files.move")}</button>
          <button className="btn btn-danger" onClick={() => onAction("delete")}><Ico name="trash" />{t("files.delete")}</button>
        </div>
      )}
    </li>
  );
}

function uploadText(i: UploadItem, t: Translate): string {
  switch (i.status) {
    case "queued":
      return t("files.uploadQueued");
    case "uploading":
      return t("files.uploadRunning", { percent: Math.floor(i.progress * 100) });
    case "conflict":
      return t("files.uploadConflict");
    case "done":
      return t("files.uploadDone");
    case "aborted":
      return t("files.uploadAborted");
    case "skipped":
      return t("files.uploadSkipped");
    case "failed":
      return i.message ?? t("files.uploadFailed");
  }
}

function UploadList({ queue, onCancel, onRetry, onClear }: { queue: UploadQueue; onCancel: (id: number) => void; onRetry: (id: number) => void; onClear: () => void }) {
  const t = useT();
  const open = activeUploads(queue);
  return (
    <section className="files-uploads" aria-label={t("files.uploads")}>
      <div className="card-head">
        <h4>{t("files.uploads")}</h4>
        {open < queue.items.length && <button className="btn btn-ghost" onClick={onClear}><Ico name="trash" />{t("files.clearUploads")}</button>}
      </div>
      <ul>
        {uploadsForDisplay(queue).map((i) => (
          <li key={i.id}>
            <div className="files-name">
              <span>{i.name}</span>
              <small className={i.status === "failed" ? "form-error" : undefined} role={i.status === "failed" ? "alert" : undefined}>
                {uploadText(i, t)}
              </small>
              {i.status === "uploading" && <progress max={1} value={i.progress} aria-label={i.name} />}
            </div>
            {(i.status === "queued" || i.status === "uploading") && (
              <button className="btn" aria-label={t("files.cancelUpload", { name: i.name })} onClick={() => onCancel(i.id)}><Ico name="close" />{t("files.cancel")}</button>
            )}
            {(i.status === "failed" || i.status === "aborted") && (
              <button className="btn" aria-label={t("files.retryUpload", { name: i.name })} onClick={() => onRetry(i.id)}><Ico name="refresh" />{t("files.retry")}</button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Woher das Blatt seine Dateien hat: Projektordner einer Session oder ein ganzer Host ab `/`. */
export type FilesSource = {
  base: string;
  title: string;
  rootLabel: string;
  hostId: string;
  /** Ordner, der beim Öffnen gezeigt wird (null: noch nicht bekannt). Ohne Angabe die Wurzel. */
  startDir?: () => Promise<string | null>;
  onUnauthorized?: () => void;
};

export function sessionSource(session: Session, t: Translate): FilesSource {
  const name = sessionLabel(session);
  return { base: `/api/sessions/${session.id}/files`, title: t("files.title", { name }), rootLabel: name, hostId: session.hostId };
}

/** Datei-Explorer als Blatt. */
export function Files({ source, onClose }: { source: FilesSource; onClose: () => void }) {
  const t = useT();
  const { hosts } = useHosts();
  const { base, rootLabel } = source;
  const [needAuth, setNeedAuth] = useState(false);
  // Vor dem ersten Laden, damit auch dessen Ablehnung ankommt.
  useEffect(() => {
    onReauthNeeded(() => setNeedAuth(true));
    return () => onReauthNeeded(null);
  }, []);
  const [dir, setDir] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [tooMany, setTooMany] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const probe = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const currentDir = useRef(dir);
  currentDir.current = dir;
  const request = useRef(0);

  // Nur die jüngste Anfrage zählt: Eine langsame Antwort darf die Liste eines anderen Ordners nicht ersetzen.
  const load = useCallback(
    async (path: string, quiet = false) => {
      const mine = ++request.current;
      const r = await listFiles(base, path);
      if (mine !== request.current) return;
      if (r.ok) {
        setListing(r);
        setListError("");
        setSelected((s) => pruneSelection(s, r.entries));
      } else if (!quiet) setListError(r.message);
    },
    [base],
  );
  const reload = () => load(currentDir.current);

  useEffect(() => {
    void load(dir);
  }, [dir, load]);

  const { queue, dispatch, cancel } = useUploads(base, (into) => {
    // Still: Ist die Verbindung weg, steht das schon beim Upload.
    if (into === currentDir.current) void load(into, true);
  }, needAuth);
  const conflict = queue.items.find((i) => i.status === "conflict");

  const entries = listing?.entries ?? [];
  const chosen = entries.filter((e) => selected.has(e.name));
  const pathOf = (e: FileEntry) => joinPath(dir, e.name);

  function clearMessages() {
    setError("");
    setTooMany(false);
  }

  function select(next: ReadonlySet<string>) {
    setTooMany(false);
    setSelected(next);
  }

  function download(url: string | null) {
    clearMessages();
    if (url === null) return setTooMany(true);
    const controller = new AbortController();
    probe.current = controller;
    setPending(url);
    void startDownload(url, setError, { controller }).then(() => setPending(null));
  }
  useEffect(() => () => probe.current?.abort(), []);

  function showDir(path: string) {
    clearMessages();
    setListing(null);
    setListError("");
    setSelected(new Set());
    setDir(path);
  }

  const started = useRef(false);
  const alive = useRef(true);
  const dialogOpen = useRef(false);
  dialogOpen.current = open !== null || conflict !== undefined;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function openStart() {
    if (started.current) return;
    void source.startDir?.().then((path) => {
      if (path === null || started.current) return;
      if (!jumpToStart({ alive: alive.current, dir: currentDir.current, dialog: dialogOpen.current })) return;
      started.current = true;
      openDir(path);
    });
  }
  // Erst hier statt als Anfangswert: So liegt jede Ebene im Verlauf, und Zurück geht nach oben.
  useEffect(openStart, []);

  function confirmed() {
    setNeedAuth(false);
    setOpen(null);
    clearMessages();
    openStart();
    void reload();
  }

  function addFiles(files: File[]) {
    clearMessages();
    if (files.length > 0) dispatch({ type: "add", dir, files, existing: entries.map((e) => e.name) });
  }

  // Ziehen gilt für das ganze Fenster: Neben dem Blatt abgelegt, würde der Browser die Datei sonst selbst öffnen.
  const drop = useRef<(data: DataTransfer) => void>(() => {});
  drop.current = (data) => {
    if (open || conflict) return;
    const items = [...data.items].filter((i) => i.kind === "file");
    const files = items.filter((i) => !i.webkitGetAsEntry()?.isDirectory).map((i) => i.getAsFile());
    addFiles(files.filter((f): f is File => f !== null));
    if (files.length < items.length) setError(t("files.noFolders"));
  };
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const dropped = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      drop.current(e.dataTransfer);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", dropped);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", dropped);
    };
  }, []);

  const uploads = activeUploads(queue);
  /** false, wenn die Person offene Uploads behalten will. */
  function close(): boolean {
    if (uploads > 0 && !confirm(t("files.closeUploads", { count: uploads }))) return false;
    onClose();
    return true;
  }

  const goTo = useSheetHistory({
    busy,
    dialog: open !== null || conflict !== undefined,
    uploads: uploads > 0,
    onShow: showDir,
    // Wie die angezeigte Rückfrage: Beim Namenskonflikt heißt Abbrechen, diese Datei zu überspringen.
    onDismiss: () => (open ? setOpen(null) : conflict && dispatch({ type: "skip", id: conflict.id })),
    onClose: close,
  });
  function openDir(path: string) {
    if (goTo(path)) return;
    clearMessages();
    void reload();
  }

  /** Schließt nur diese Rückfrage, nicht eine inzwischen geöffnete andere. */
  const closeDialog = (mine: Open) => setOpen((now) => (now === mine ? null : now));

  /** Löschen und Verschieben: Schritte nacheinander bis zum ersten Fehler, danach immer die Liste neu laden. */
  async function runAll<T>(mine: Open, steps: T[], run: (step: T) => Promise<string | null>) {
    setBusy(true);
    clearMessages();
    for (const s of steps) {
      const message = await run(s);
      if (message !== null) {
        setError(message);
        break;
      }
    }
    setBusy(false);
    closeDialog(mine);
    await reload();
  }

  const remove = (mine: Open, list: FileEntry[]) =>
    runAll(mine, chunked(list.map(pathOf), MAX_ARCHIVE_ENTRIES), async (paths) => {
      const r = await deleteEntries(base, paths);
      return r.ok ? null : r.message;
    });

  const move = (mine: Open, list: FileEntry[], target: string) =>
    runAll(mine, list, async (e) => {
      const r = await renameEntry(base, pathOf(e), joinPath(target, e.name));
      return r.ok ? null : `${e.name}: ${r.message}`;
    });

  /** Neuer Ordner und Umbenennen: Der Fehler steht im Dialog, die Liste wird in jedem Fall neu geladen. */
  async function named(run: Promise<{ ok: true } | { ok: false; message: string }>): Promise<string | null> {
    clearMessages();
    setBusy(true);
    const r = await run;
    await reload();
    setBusy(false);
    return r.ok ? null : r.message;
  }

  /** Freier Name nach dem heutigen Stand des Zielordners, der nicht der geöffnete sein muss. */
  async function renameUpload(item: UploadItem) {
    const r = await listFiles(base, item.dir);
    const taken = takenNames(queue, item.dir, r.ok ? r.entries : entries);
    dispatch({ type: "rename", id: item.id, name: nextFreeName(item.name, taken) });
  }

  const downloads: Download = { pending, start: download };
  function ask(next: Open) {
    clearMessages();
    setOpen(next);
  }
  const folderLabel = (path: string) => (path === "" ? rootLabel : rootLabel === "/" ? `/${path}` : path);

  let dialog: ReactNode = null;
  if (open?.kind === "mkdir") {
    dialog = (
      <NameDialog label={t("files.folderName")} action={t("files.create")} busy={busy} onSubmit={(name) => named(makeFolder(base, joinPath(dir, name)))} onClose={() => closeDialog(open)} />
    );
  } else if (open?.kind === "rename") {
    const entry = open.entries[0]!;
    dialog = (
      <NameDialog
        label={t("files.newName", { name: entry.name })}
        initial={entry.name}
        action={t("files.save")}
        busy={busy}
        onSubmit={(name) => named(renameEntry(base, pathOf(entry), joinPath(dir, name)))}
        onClose={() => closeDialog(open)}
      />
    );
  } else if (open?.kind === "delete") {
    dialog = <DeleteDialog entries={open.entries} busy={busy} onConfirm={() => void remove(open, open.entries)} onClose={() => closeDialog(open)} />;
  } else if (open?.kind === "move") {
    dialog = (
      <MoveDialog
        base={base}
        rootLabel={rootLabel}
        names={open.entries.map((e) => e.name)}
        paths={open.entries.map(pathOf)}
        busy={busy}
        onMove={(target) => void move(open, open.entries, target)}
        onClose={() => closeDialog(open)}
      />
    );
  } else if (conflict) {
    dialog = (
      <ConflictDialog
        key={conflict.id}
        item={conflict}
        folder={folderLabel(conflict.dir)}
        onOverwrite={() => dispatch({ type: "overwrite", id: conflict.id })}
        onRename={() => renameUpload(conflict)}
        onSkip={() => dispatch({ type: "skip", id: conflict.id })}
      />
    );
  }

  return (
    <Sheet label={source.title} className="files-sheet">
      <div className="card-head">
        <div className="files-title">
          <h3>{source.title}</h3>
          <p className="muted small">{hosts.find((h) => h.id === source.hostId)?.name}</p>
        </div>
        <button className="btn btn-ghost" disabled={busy} onClick={close}><Ico name="close" />{t("files.close")}</button>
      </div>
      {(error || tooMany) && <p className="form-error" role="alert">{error || t("files.tooManySelected")}</p>}
      {needAuth ? (
        <ReauthPrompt
          texts={{ passkey: "files.reauthPasskey", password: "files.reauthPassword", button: "files.reauthButton" }}
          onConfirmed={confirmed}
          onUnauthorized={source.onUnauthorized ?? (() => location.reload())}
        />
      ) : dialog ?? (
        <>
          <Crumbs path={dir} rootLabel={rootLabel} onOpen={openDir} />
          {listError && <p className="form-error" role="alert">{listError}</p>}
          {listing === null && !listError && <p className="muted" role="status">{t("files.loading")}</p>}
          {entries.length > 0 && (
            <label className="check files-all">
              <input type="checkbox" checked={chosen.length === entries.length} onChange={() => select(toggleAll(selected, entries))} />
              {chosen.length > 0 ? t("files.selected", { count: chosen.length }) : t("files.selectAll")}
            </label>
          )}
          <ul className="files-list">
            {listing !== null && entries.length === 0 && <li className="muted">{t("files.empty")}</li>}
            {entries.map((e) => (
              <FileRow
                key={e.name}
                entry={e}
                path={pathOf(e)}
                base={base}
                selected={selected.has(e.name)}
                onSelect={() => select(toggleSelected(selected, e.name))}
                onOpen={() => openDir(pathOf(e))}
                onAction={(kind) => ask({ kind, entries: [e] })}
                download={downloads}
              />
            ))}
          </ul>
          {listing !== null && listing.skipped > 0 && (
            <p className="muted small">{listing.skipped === 1 ? t("files.skippedOne") : t("files.skipped", { count: listing.skipped })}</p>
          )}
        </>
      )}
      {!open && queue.items.length > 0 && (
        <UploadList queue={queue} onCancel={cancel} onRetry={(i) => dispatch({ type: "retry", id: i })} onClear={() => dispatch({ type: "clear" })} />
      )}
      {!dialog && !needAuth && (
        <div className="clip-actions files-actions">
          {chosen.length > 0 ? (
            <>
              <ZipButton url={archiveRequest(base, chosen.map(pathOf))} download={downloads} />
              <button className="btn" onClick={() => ask({ kind: "move", entries: chosen })}><Ico name="move" />{t("files.move")}</button>
              <button className="btn btn-danger" onClick={() => ask({ kind: "delete", entries: chosen })}><Ico name="trash" />{t("files.delete")}</button>
            </>
          ) : (
            <>
              <button className="btn btn-primary" disabled={listing === null} onClick={() => picker.current?.click()}><Ico name="upload" />{t("files.upload")}</button>
              <button className="btn" disabled={listing === null} onClick={() => ask({ kind: "mkdir" })}><Ico name="newFolder" />{t("files.newFolder")}</button>
              <button
                className="btn"
                onClick={() => {
                  clearMessages();
                  void reload();
                }}
              >
                <Ico name="refresh" />
                {t("files.refresh")}
              </button>
              <span className="muted small only-desktop">{t("files.dropHint")}</span>
            </>
          )}
        </div>
      )}
      {!dialog && showsZipHint(source.hostId, LOCAL_HOST.id) && <p className="muted small files-zip-hint">{t("files.zipHintRemote")}</p>}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles([...(e.target.files ?? [])]);
          e.target.value = ""; // dieselbe Datei lässt sich danach erneut wählen
        }}
      />
      {dragging && !dialog && <div className="files-drop" role="status">{t("files.uploadHere", { folder: folderLabel(dir) })}</div>}
    </Sheet>
  );
}
