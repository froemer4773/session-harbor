import { FormEvent, ReactNode, useEffect, useState } from "react";
import { listFiles } from "./filesApi";
import { canMoveAllInto, canMoveInto, crumbs, isPlainName, joinPath, nameSummary, type FileEntry, type UploadItem } from "./filesModel";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";

// Rückfragen des Datei-Explorers. Sie stehen im Blatt an der Stelle der Liste, nicht als zweites Fenster darüber.

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="files-dialog" role="group" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </div>
  );
}

/** Eine begonnene Aktion lässt sich nicht abbrechen; das steht da, solange sie läuft. */
function Working({ busy }: { busy: boolean }) {
  const t = useT();
  return busy ? <p className="muted" role="status">{t("files.working")}</p> : null;
}

/** Pfadleiste; die Wurzel trägt den Namen der Session. */
export function Crumbs({ path, rootLabel, onOpen }: { path: string; rootLabel: string; onOpen: (path: string) => void }) {
  const t = useT();
  return (
    <nav className="files-crumbs" aria-label={t("files.path")}>
      {crumbs(path).map((c) => (
        <span key={c.path}>
          {c.path !== "" && !(rootLabel === "/" && !c.path.includes("/")) && <span aria-hidden="true">/</span>}
          <button type="button" aria-current={c.path === path ? "page" : undefined} onClick={() => onOpen(c.path)}>
            {c.label || rootLabel}
          </button>
        </span>
      ))}
    </nav>
  );
}

/** Name eingeben (neuer Ordner, Umbenennen). Bei einem Fehler bleibt die Eingabe stehen. */
export function NameDialog({
  label,
  initial = "",
  action,
  busy,
  onSubmit,
  onClose,
}: {
  label: string;
  initial?: string;
  action: string;
  busy: boolean;
  /** Fehlertext oder null bei Erfolg. */
  onSubmit: (name: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const name = value.trim();
    if (initial !== "" && (name === initial || value === initial)) return onClose();
    if (!isPlainName(name)) return setError(t("err.files.invalidName"));
    setError("");
    const message = await onSubmit(name);
    if (message === null) onClose();
    else setError(message);
  }

  return (
    <form className="files-dialog" onSubmit={(e) => void submit(e)}>
      <label className="field">
        <span>{label}</span>
        <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <Working busy={busy} />
      <div className="clip-actions">
        <button className="btn btn-primary" type="submit" disabled={busy || value.trim() === ""}><Ico name="check" />{action}</button>
        <button className="btn" type="button" disabled={busy} onClick={onClose}><Ico name="close" />{t("files.cancel")}</button>
      </div>
    </form>
  );
}

export function DeleteDialog({ entries, busy, onConfirm, onClose }: { entries: FileEntry[]; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const t = useT();
  const isDir = new Map(entries.map((e) => [e.name, e.type === "dir"]));
  const { shown, more } = nameSummary(entries.map((e) => e.name));
  const hiddenFolders = entries.slice(shown.length).some((e) => e.type === "dir");
  return (
    <Dialog title={t("files.deleteTitle")}>
      <ul className="files-names">
        {shown.map((name) => (
          <li key={name}>{isDir.get(name) ? t("files.deleteFolder", { name }) : name}</li>
        ))}
        {more > 0 && <li>{t(hiddenFolders ? "files.moreWithFolders" : "files.andMore", { count: more })}</li>}
      </ul>
      <p>{t("files.deleteFinal")}</p>
      <Working busy={busy} />
      <div className="clip-actions">
        <button className="btn btn-danger" disabled={busy} onClick={onConfirm}>{t("files.delete")}</button>
        <button className="btn" autoFocus disabled={busy} onClick={onClose}><Ico name="close" />{t("files.cancel")}</button>
      </div>
    </Dialog>
  );
}

/** Zielordner wählen: nur Ordner, ab dem Projektordner. */
export function MoveDialog({
  base,
  rootLabel,
  names,
  paths,
  busy,
  onMove,
  onClose,
}: {
  base: string;
  rootLabel: string;
  names: string[];
  paths: string[];
  busy: boolean;
  onMove: (dir: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [dir, setDir] = useState("");
  const [folders, setFolders] = useState<string[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setFolders(null);
    setError("");
    void listFiles(base, dir).then((r) => {
      if (!alive) return;
      if (r.ok) setFolders(r.entries.filter((e) => e.type === "dir").map((e) => e.name));
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [base, dir]);

  return (
    <Dialog title={names.length === 1 ? t("files.moveTitleOne", { name: names[0]! }) : t("files.moveTitle", { count: names.length })}>
      <Crumbs path={dir} rootLabel={rootLabel} onOpen={setDir} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <ul className="files-list">
        {folders === null && !error && <li className="muted">{t("files.loading")}</li>}
        {folders?.length === 0 && <li className="muted">{t("files.noSubfolders")}</li>}
        {folders?.map((name) => {
          const path = joinPath(dir, name);
          return (
            <li key={name}>
              <button
                type="button"
                className="files-name is-folder"
                disabled={!paths.every((p) => canMoveInto(p, path))}
                aria-label={t("files.openFolder", { name })}
                onClick={() => setDir(path)}
              >
                <span>{name}/</span>
              </button>
            </li>
          );
        })}
      </ul>
      <Working busy={busy} />
      <div className="clip-actions">
        <button className="btn btn-primary" disabled={busy || folders === null || !canMoveAllInto(paths, dir)} onClick={() => onMove(dir)}>
          <Ico name="move" />{t("files.moveHere")}
        </button>
        <button className="btn" disabled={busy} onClick={onClose}><Ico name="close" />{t("files.cancel")}</button>
      </div>
    </Dialog>
  );
}

export function ConflictDialog({
  item,
  folder,
  onOverwrite,
  onRename,
  onSkip,
}: {
  item: UploadItem;
  folder: string;
  onOverwrite: () => void;
  onRename: () => Promise<void>;
  onSkip: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={t("files.conflictTitle")}>
      <p role="alert">{t("files.conflictText", { name: item.name, folder })}</p>
      <div className="clip-actions">
        <button
          className="btn btn-primary"
          autoFocus
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onRename();
          }}
        >
          <Ico name="copy" />{t("files.keepBoth")}
        </button>
        <button className="btn btn-danger" disabled={busy} onClick={onOverwrite}><Ico name="refresh" />{t("files.overwrite")}</button>
        <button className="btn" disabled={busy} onClick={onSkip}><Ico name="open" />{t("files.skip")}</button>
      </div>
    </Dialog>
  );
}
