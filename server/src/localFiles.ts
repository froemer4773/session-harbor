import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { FilesError, isPartName, parseName, type FilesErrorCode } from "./filesPath.js";
import { ARCHIVE_LIMITS, type ArchiveLimits, type FileEntry, type SessionFiles } from "./sessionTargets.js";
import { ZIP_MAX_ENTRIES, zipStream, type ZipItem } from "./zip.js";

// Dateischicht des Datei-Explorers für den lokalen Projektordner. Regel für jeden Pfad: Die Eltern werden Teil für
// Teil aufgelöst und müssen unter der echten Wurzel bleiben; das letzte Teil wird nie verfolgt (nur `read` und `list`
// folgen einem Symlink, und auch das nur, wenn sein Ziel unter der Wurzel liegt).

const errno = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

const ERRNO: Record<string, FilesErrorCode> = {
  ENOENT: "notFound",
  ENOTDIR: "notADirectory",
  EEXIST: "exists",
  EISDIR: "isDirectory",
};

/** Übersetzt fs-Fehler; der ursprüngliche Text entfällt, weil er absolute Pfade enthält. */
function toFilesError(err: unknown): FilesError {
  if (err instanceof FilesError) return err;
  const code = errno(err);
  return new FilesError((code && ERRNO[code]) || "ioError", `file operation failed (${code ?? "unknown"})`);
}

async function translated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toFilesError(err);
  }
}

const isInside = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

function toEntry(name: string, st: Stats): FileEntry {
  const type = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  return { name, type, size: st.size, mtime: Math.round(st.mtimeMs) };
}

const collator = new Intl.Collator("en", { sensitivity: "accent" });
export const byTypeAndName = (a: FileEntry, b: FileEntry) =>
  Number(b.type === "dir") - Number(a.type === "dir") || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1);

/** Lässt sich der Name über die Schnittstelle ansprechen? */
export function isAddressable(name: string): boolean {
  try {
    parseName(name);
    return true;
  } catch {
    return false;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (err) {
    if (errno(err) === "ENOENT") return false;
    throw err;
  }
}

const existsError = () => new FilesError("exists", "target already exists");

/** Name der Teildatei, siehe `isPartName`; lange Namen werden gekürzt, damit 255 Bytes nicht überschritten werden. */
export function partName(name: string): string {
  let short = "";
  for (const ch of name) {
    if (Buffer.byteLength(short + ch) > 200) break;
    short += ch;
  }
  return `.${short}.part-${randomBytes(8).toString("hex")}`;
}

// Dateisysteme ohne Hardlinks (z. B. FAT) melden einen dieser Fehler.
const NO_LINK = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV"]);

/** Verschiebt eine normale Datei, ohne ein vorhandenes Ziel zu überschreiben (atomar, soweit es Hardlinks gibt). */
async function moveFileNoOverwrite(from: string, to: string): Promise<void> {
  try {
    await fs.link(from, to);
  } catch (err) {
    if (!NO_LINK.has(errno(err) ?? "")) throw err;
    if (await exists(to)) throw existsError();
    await fs.rename(from, to);
    return;
  }
  try {
    await fs.unlink(from);
  } catch (err) {
    // Die Quelle ließ sich nicht entfernen: neuen Namen zurücknehmen, sonst gäbe es die Datei zweimal.
    await fs.unlink(to).catch(() => {});
    throw err;
  }
}

export function localFiles(root: string): SessionFiles {
  /** Löst einen Ordnerpfad Teil für Teil auf; jeder Zwischenschritt muss unter der Wurzel liegen. */
  async function resolveDir(parts: string[]): Promise<string> {
    const realRoot = await fs.realpath(root);
    let cur = realRoot;
    for (const part of parts) {
      cur = await fs.realpath(path.join(cur, part));
      if (!isInside(realRoot, cur)) throw new FilesError("outsideRoot", "path is outside the project folder");
    }
    if (!(await fs.stat(cur)).isDirectory()) throw new FilesError("notADirectory", "not a folder");
    return cur;
  }

  /** Eltern aufgelöst und geprüft, letztes Teil unverfolgt. Die Teile werden hier noch einmal selbst geprüft. */
  async function locate(rel: string[]): Promise<{ dir: string; name: string; full: string }> {
    if (rel.length === 0) throw new FilesError("rootForbidden", "not allowed for the project folder itself");
    rel.forEach(parseName);
    const dir = await resolveDir(rel.slice(0, -1));
    const name = rel[rel.length - 1];
    return { dir, name, full: path.join(dir, name) };
  }

  /** Wie `locate`, für neu entstehende Namen: Teildatei-Namen blendet die Liste aus, sie wären danach unsichtbar. */
  async function locateNew(rel: string[]) {
    if (rel.length > 0 && isPartName(rel[rel.length - 1])) throw new FilesError("invalidName", "name is reserved");
    return locate(rel);
  }

  /** Wie `read`; `undefined`, wenn es die Datei nicht mehr gibt. */
  const openIfPresent = (rel: string[]) =>
    files.read(rel).catch((err) => {
      if (err instanceof FilesError && err.code === "notFound") return undefined;
      throw err;
    });

  /**
   * Durchläuft die Auswahl vollständig und prüft die Grenzen, bevor der erste Eintrag geliefert wird. Übersprungen wird,
   * was die Liste ausblendet, und alles außer Dateien und Ordnern; Symlinks werden nie verfolgt. Die Größen gelten nur
   * für diese Prüfung: Beim Packen zählt, was dann in den Dateien steht, und inzwischen Gelöschtes entfällt.
   */
  async function archiveItems(rels: string[][], limits: ArchiveLimits): Promise<ZipItem[]> {
    const items: ZipItem[] = [];
    let count = 0;
    let bytes = 0;

    async function add(rel: string[], full: string, name: string, st: Stats): Promise<void> {
      if (st.isFile()) {
        count++;
        bytes += st.size;
        // Rechte schon hier prüfen, sonst bräche das ZIP erst mitten im Strom ab.
        await fs.access(full, constants.R_OK);
        items.push({ name, mtime: st.mtimeMs, open: () => openIfPresent(rel) });
      } else if (st.isDirectory()) {
        const before = items.length;
        for (const child of await fs.readdir(full)) {
          if (isPartName(child) || !isAddressable(child)) continue;
          const childFull = path.join(full, child);
          const childStat = await fs.lstat(childFull).catch((err) => {
            if (errno(err) === "ENOENT") return undefined; // gerade gelöscht
            throw err;
          });
          if (childStat) await add([...rel, child], childFull, `${name}/${child}`, childStat);
        }
        if (items.length === before) items.push({ name, mtime: st.mtimeMs, dir: true });
      }
      if (count > limits.maxFiles || bytes > limits.maxBytes || items.length > ZIP_MAX_ENTRIES) {
        throw new FilesError("tooLarge", "selection is too large");
      }
    }

    const names = new Set<string>();
    for (const rel of new Map(rels.map((r) => [r.join("/"), r])).values()) {
      const { name, full } = await locate(rel);
      const st = await fs.lstat(full);
      if (isPartName(name)) continue;
      // Im ZIP steht nur der letzte Teil: Gleiche Namen aus verschiedenen Ordnern lägen dort übereinander.
      if (names.has(name)) throw existsError();
      names.add(name);
      await add(rel, full, name, st);
    }
    return items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  const files: SessionFiles = {
    list: (rel) =>
      translated(async () => {
        rel.forEach(parseName);
        const dir = await resolveDir(rel);
        const names = (await fs.readdir(dir)).filter((n) => !isPartName(n));
        const all = await Promise.all(
          names.map(async (name) => {
            if (!isAddressable(name)) return undefined;
            // Scheitert lstat (gerade gelöscht, Name kein gültiges UTF-8), zählt der Eintrag als übersprungen.
            return fs.lstat(path.join(dir, name)).then((st) => toEntry(name, st), () => undefined);
          }),
        );
        const entries = all.filter((e): e is FileEntry => e !== undefined).sort(byTypeAndName);
        return { entries, skipped: names.length - entries.length };
      }),

    stat: (rel) =>
      translated(async () => {
        if (rel.length === 0) return toEntry("", await fs.stat(await resolveDir([])));
        const { name, full } = await locate(rel);
        return toEntry(name, await fs.lstat(full));
      }),

    read: (rel) =>
      translated(async () => {
        const { full } = await locate(rel);
        const real = await fs.realpath(full);
        if (!isInside(await fs.realpath(root), real)) {
          throw new FilesError("outsideRoot", "path is outside the project folder");
        }
        // O_NOFOLLOW: falls der aufgelöste Pfad inzwischen durch einen Symlink ersetzt wurde.
        // O_NONBLOCK: eine FIFO darf das Öffnen nicht blockieren. Beides gibt es unter Windows nicht.
        const handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const st = await handle.stat();
          if (st.isDirectory()) throw new FilesError("isDirectory", "is a folder");
          if (!st.isFile()) throw new FilesError("ioError", "not a regular file");
          if (st.size === 0) {
            // /proc meldet 0, obwohl Inhalt da ist: lieber ein Fehler als still eine leere Datei.
            const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, 0);
            if (bytesRead > 0) throw new FilesError("ioError", "virtual file without a size");
            await handle.close();
            return { size: 0, stream: Readable.from([]) };
          }
          // `end`: wächst die Datei beim Lesen, bleibt es bei der gemeldeten Größe.
          return { size: st.size, stream: handle.createReadStream({ start: 0, end: st.size - 1 }) };
        } catch (err) {
          await handle.close().catch(() => {});
          throw err;
        }
      }),

    write(rel, stream, { overwrite, maxBytes }) {
      // Ein Fehler des Stroms vor Beginn des Lesens wäre sonst unbehandelt; das Lesen unten meldet ihn trotzdem.
      stream.on("error", () => {});
      return translated(async () => {
        const { dir, name, full } = await locateNew(rel);
        // Früh ablehnen, bevor Daten fließen; verbindlich ist die Prüfung beim Umbenennen am Ende.
        const target = await fs.lstat(full).catch((err) => {
          if (errno(err) === "ENOENT") return undefined;
          throw err;
        });
        if (target && !overwrite) throw existsError();
        if (target?.isDirectory()) throw new FilesError("isDirectory", "is a folder");

        const tmp = path.join(dir, partName(name));
        const handle = await fs.open(tmp, "wx");
        try {
          let size = 0;
          try {
            // Rechte der ersetzten Datei übernehmen, schon vor dem Inhalt (eine 0600-Datei bleibt durchgehend privat).
            // Nur bei normalen Dateien: Ein Symlink meldet immer 0777.
            if (target?.isFile()) {
              const mode = target.mode & 0o777;
              if (((await handle.stat()).mode & 0o777) !== mode) await handle.chmod(mode);
            }
            // Der Strom wird bei einem Abbruch nicht zerstört: Beim Hochladen hängt daran die Verbindung,
            // über die der Aufrufer noch antworten muss.
            for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
              const buf: Buffer = Buffer.from(chunk);
              size += buf.length;
              if (size > maxBytes) throw new FilesError("tooLarge", "file is too large");
              await handle.writeFile(buf); // schreibt ab der aktuellen Position weiter
            }
          } finally {
            await handle.close();
          }
          if (overwrite) await fs.rename(tmp, full);
          else await moveFileNoOverwrite(tmp, full);
          return { size };
        } catch (err) {
          await fs.rm(tmp, { force: true }).catch(() => {});
          throw err;
        }
      });
    },

    mkdir: (rel) => translated(async () => fs.mkdir((await locateNew(rel)).full)),

    rename: (from, to) =>
      translated(async () => {
        const src = await locate(from);
        const st = await fs.lstat(src.full);
        const intoItself = () => new FilesError("intoItself", "cannot move a folder into itself");
        if (st.isDirectory() && to.length > from.length && from.every((p, i) => p === to[i])) throw intoItself();
        const dst = await locateNew(to);
        // Auf den aufgelösten Pfaden noch einmal, weil ein Symlink in den Ordner selbst führen kann.
        if (st.isDirectory() && isInside(src.full, dst.dir)) throw intoItself();
        if (st.isFile()) return moveFileNoOverwrite(src.full, dst.full);
        // Ordner und Symlinks: rename würde einen leeren Ordner bzw. eine Datei ersetzen, daher vorher prüfen.
        if (await exists(dst.full)) throw existsError();
        await fs.rename(src.full, dst.full);
      }),

    remove: (rel) =>
      translated(async () => {
        // fs.rm folgt keinen Symlinks: Es entfernt nur den Link, auch innerhalb eines gelöschten Ordners.
        await fs.rm((await locate(rel)).full, { recursive: true });
      }),

    removeMany: async (rels, onRemoved) => {
      for (const rel of rels) {
        // erst die Pfade selbst prüfen (Wurzel, Namen), dann löschen
        if (rel.length === 0) throw new FilesError("rootForbidden", "not allowed for the project folder itself");
        rel.forEach(parseName);
      }
      for (const rel of rels) {
        await files.remove(rel);
        onRemoved?.(rel);
      }
    },

    // Der Durchlauf startet erst beim ersten Lesen. Fehler daraus (fehlt, zu groß) kommen als Fehler des Stroms, aber
    // immer vor dem ersten Byte: Der Aufrufer kann also noch normal antworten, solange er nichts gelesen hat. Danach
    // bricht das ZIP nur noch ab, wenn Dateien so wachsen, dass die Obergrenze überschritten ist, oder Lesen scheitert.
    archive: (rels, limits = ARCHIVE_LIMITS) =>
      zipStream(
        (async function* () {
          yield* await translated(() => archiveItems(rels, limits));
        })(),
        limits.maxBytes,
      ),
  };
  return files;
}
