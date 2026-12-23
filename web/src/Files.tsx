import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { deleteEntries, listFiles, makeFolder, renameEntry } from "./filesApi";
import {
  MAX_ARCHIVE_ENTRIES,
  activeUploads,
  archiveRequest,
  chunked,
  downloadUrl,
  formatSize,
  joinPath,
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
import { useHosts } from "./useHosts";
import { Session, sessionLabel } from "./useSessions";
import { useUploads } from "./useUploads";

type Listing = { entries: FileEntry[]; skipped: number };
type Open = { kind: "mkdir" } | { kind: "rename" | "move" | "delete"; entries: FileEntry[] };

function metaText(e: FileEntry, t: Translate): string {
  const what = { file: formatSize(e.size), dir: t("files.typeFolder"), link: t("files.typeLink"), other: t("files.typeOther") }[e.type];
  const date = new Date(e.mtime).toLocaleString(intlLocale(), { dateStyle: "short", timeStyle: "short" });
  return `${what} · ${date}`;
}

/** ZIP-Download als normaler Link; ist die Auswahl zu groß, stattdessen ein Hinweis. */
function ZipButton({ url, onTooMany }: { url: string | null; onTooMany: () => void }) {
  const t = useT();
  return url === null ? (
    <button className="btn" onClick={onTooMany}>{t("files.zip")}</button>
  ) : (
    <a className="btn" href={url} download>{t("files.zip")}</a>
  );
}

function FileRow({
  entry,
  path,
  sessionId,
  selected,
  onSelect,
  onOpen,
  onAction,
  onTooMany,
}: {
  entry: FileEntry;
  path: string;
  sessionId: number;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onAction: (kind: "rename" | "move" | "delete") => void;
  onTooMany: () => void;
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
          <a className="btn btn-ghost btn-icon" href={downloadUrl(sessionId, path)} download aria-label={t("files.download", { name })} title={t("files.download", { name })}>
            ↓
          </a>
        )}
        <button className="btn btn-ghost btn-icon" aria-expanded={menu} aria-label={t("files.moreActions", { name })} onClick={() => setMenu((v) => !v)}>
          ⋯
        </button>
      </div>
      {menu && (
        <div className="files-menu">
          {type === "dir" && <ZipButton url={archiveRequest(sessionId, [path])} onTooMany={onTooMany} />}
          <button className="btn" onClick={() => onAction("rename")}>{t("files.rename")}</button>
          <button className="btn" onClick={() => onAction("move")}>{t("files.move")}</button>
          <button className="btn btn-danger" onClick={() => onAction("delete")}>{t("files.delete")}</button>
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
        {open < queue.items.length && <button className="btn btn-ghost" onClick={onClear}>{t("files.clearUploads")}</button>}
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
              <button className="btn" aria-label={t("files.cancelUpload", { name: i.name })} onClick={() => onCancel(i.id)}>{t("files.cancel")}</button>
            )}
            {(i.status === "failed" || i.status === "aborted") && (
              <button className="btn" aria-label={t("files.retryUpload", { name: i.name })} onClick={() => onRetry(i.id)}>{t("files.retry")}</button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Datei-Explorer einer Claude Code Session: ein Blatt ab ihrem Projektordner. */
export function Files({ session, onClose }: { session: Session; onClose: () => void }) {
  const t = useT();
  const { hosts } = useHosts();
  const { id } = session;
  const rootLabel = sessionLabel(session);
  const [dir, setDir] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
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
    async (path: string) => {
      const mine = ++request.current;
      const r = await listFiles(id, path);
      if (mine !== request.current) return;
      if (r.ok) {
        setListing(r);
        setListError("");
        setSelected((s) => pruneSelection(s, r.entries));
      } else setListError(r.message);
    },
    [id],
  );
  const reload = () => load(currentDir.current);

  useEffect(() => {
    void load(dir);
  }, [dir, load]);

  const { queue, dispatch, cancel } = useUploads(id, (into) => {
    if (into === currentDir.current) void reload();
  });
  const conflict = queue.items.find((i) => i.status === "conflict");

  const entries = listing?.entries ?? [];
  const chosen = entries.filter((e) => selected.has(e.name));
  const pathOf = (e: FileEntry) => joinPath(dir, e.name);

  function openDir(path: string) {
    setError("");
    if (path === dir) return void reload();
    setListing(null);
    setListError("");
    setSelected(new Set());
    setDir(path);
  }

  function addFiles(files: File[]) {
    setError("");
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

  function close() {
    const count = activeUploads(queue);
    if (count === 0 || confirm(t("files.closeUploads", { count }))) onClose();
  }

  /** Löschen und Verschieben: Schritte nacheinander bis zum ersten Fehler, danach immer die Liste neu laden. */
  async function runAll<T>(steps: T[], run: (step: T) => Promise<string | null>) {
    setBusy(true);
    setError("");
    for (const s of steps) {
      const message = await run(s);
      if (message !== null) {
        setError(message);
        break;
      }
    }
    setBusy(false);
    setOpen(null);
    await reload();
  }

  const remove = (list: FileEntry[]) =>
    runAll(chunked(list.map(pathOf), MAX_ARCHIVE_ENTRIES), async (paths) => {
      const r = await deleteEntries(id, paths);
      return r.ok ? null : r.message;
    });

  const move = (list: FileEntry[], target: string) =>
    runAll(list, async (e) => {
      const r = await renameEntry(id, pathOf(e), joinPath(target, e.name));
      return r.ok ? null : `${e.name}: ${r.message}`;
    });

  /** Neuer Ordner und Umbenennen: Der Fehler steht im Dialog, die Liste wird in jedem Fall neu geladen. */
  async function named(run: Promise<{ ok: true } | { ok: false; message: string }>): Promise<string | null> {
    setError("");
    const r = await run;
    await reload();
    return r.ok ? null : r.message;
  }

  /** Freier Name nach dem heutigen Stand des Zielordners, der nicht der geöffnete sein muss. */
  async function renameUpload(item: UploadItem) {
    const r = await listFiles(id, item.dir);
    const taken = takenNames(queue, item.dir, r.ok ? r.entries : entries);
    dispatch({ type: "rename", id: item.id, name: nextFreeName(item.name, taken) });
  }

  const tooMany = () => setError(t("files.tooManySelected"));
  function ask(next: Open) {
    setError("");
    setOpen(next);
  }
  const closeDialog = () => setOpen(null);
  const folderLabel = (path: string) => (path === "" ? rootLabel : path);

  let dialog: ReactNode = null;
  if (open?.kind === "mkdir") {
    dialog = (
      <NameDialog label={t("files.folderName")} action={t("files.create")} onSubmit={(name) => named(makeFolder(id, joinPath(dir, name)))} onClose={closeDialog} />
    );
  } else if (open?.kind === "rename") {
    const entry = open.entries[0]!;
    dialog = (
      <NameDialog
        label={t("files.newName", { name: entry.name })}
        initial={entry.name}
        action={t("files.save")}
        onSubmit={(name) => named(renameEntry(id, pathOf(entry), joinPath(dir, name)))}
        onClose={closeDialog}
      />
    );
  } else if (open?.kind === "delete") {
    dialog = <DeleteDialog entries={open.entries} busy={busy} onConfirm={() => void remove(open.entries)} onClose={closeDialog} />;
  } else if (open?.kind === "move") {
    dialog = (
      <MoveDialog
        sessionId={id}
        rootLabel={rootLabel}
        names={open.entries.map((e) => e.name)}
        paths={open.entries.map(pathOf)}
        busy={busy}
        onMove={(target) => void move(open.entries, target)}
        onClose={closeDialog}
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
    <Sheet label={t("files.title", { name: rootLabel })} className="files-sheet">
      <div className="card-head">
        <div className="files-title">
          <h3>{t("files.title", { name: rootLabel })}</h3>
          <p className="muted small">{hosts.find((h) => h.id === session.hostId)?.name}</p>
        </div>
        <button className="btn btn-ghost" onClick={close}>{t("files.close")}</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {dialog ?? (
        <>
          <Crumbs path={dir} rootLabel={rootLabel} onOpen={openDir} />
          {listError && <p className="form-error" role="alert">{listError}</p>}
          {listing === null && !listError && <p className="muted" role="status">{t("files.loading")}</p>}
          {entries.length > 0 && (
            <label className="check files-all">
              <input type="checkbox" checked={chosen.length === entries.length} onChange={() => setSelected(toggleAll(selected, entries))} />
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
                sessionId={id}
                selected={selected.has(e.name)}
                onSelect={() => setSelected(toggleSelected(selected, e.name))}
                onOpen={() => openDir(pathOf(e))}
                onAction={(kind) => ask({ kind, entries: [e] })}
                onTooMany={tooMany}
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
      {!dialog && (
        <div className="clip-actions files-actions">
          {chosen.length > 0 ? (
            <>
              <ZipButton url={archiveRequest(id, chosen.map(pathOf))} onTooMany={tooMany} />
              <button className="btn" onClick={() => ask({ kind: "move", entries: chosen })}>{t("files.move")}</button>
              <button className="btn btn-danger" onClick={() => ask({ kind: "delete", entries: chosen })}>{t("files.delete")}</button>
            </>
          ) : (
            <>
              <button className="btn btn-primary" disabled={listing === null} onClick={() => picker.current?.click()}>{t("files.upload")}</button>
              <button className="btn" disabled={listing === null} onClick={() => ask({ kind: "mkdir" })}>{t("files.newFolder")}</button>
              <button className="btn" onClick={() => void reload()}>{t("files.refresh")}</button>
              <span className="muted small only-desktop">{t("files.dropHint")}</span>
            </>
          )}
        </div>
      )}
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
