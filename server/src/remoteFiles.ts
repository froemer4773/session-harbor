import { PassThrough, type Readable } from "node:stream";
import { FilesError, isPartName, parseName, type FilesErrorCode } from "./filesPath.js";
import { byTypeAndName, isAddressable, partName } from "./localFiles.js";
import type { FileEntry, SessionFiles } from "./sessionTargets.js";
import { shq, type RunResult, type SshProc } from "./ssh.js";

// Dateischicht des Datei-Explorers für den Projektordner einer Session auf einem Fremdhost (Linux mit POSIX-sh und
// GNU-Werkzeugen: realpath, find -printf, stat -c, ln -T, mv -T, chmod --reference). Dieselben Regeln wie `localFiles`:
// Die Eltern werden Teil für Teil aufgelöst und müssen unter der echten Wurzel bleiben, das letzte Teil wird nie
// verfolgt (nur `read` und `list` folgen einem Symlink, wenn sein Ziel unter der Wurzel liegt).
//
// Jede Aktion ist ein festes Skript (`sh -c SKRIPT sh ARG…`). Alles Veränderliche kommt nur als Argument hinein, jedes
// Argument mit `shq` in einfachen Anführungszeichen; das Skript selbst enthält keine Eingabe. Pfade stammen von
// `parseRel`/`parseName`, die Wurzel immer aus der Datenbank. Fehler des Skripts kommen als Exit-Code zurück.

const EXIT_CODES: Record<number, FilesErrorCode> = {
  41: "outsideRoot",
  42: "notFound",
  43: "exists",
  44: "isDirectory",
  45: "notADirectory",
  46: "intoItself",
};

/** Übersetzt den Exit-Code eines Skripts oder von ssh; Texte enthalten nie Pfade oder Host. */
function exitError(code: number | null): FilesError {
  if (code === 255) return new FilesError("hostUnreachable", "the host is not reachable");
  if (code === null) return new FilesError("ioError", "file operation timed out");
  return new FilesError(EXIT_CODES[code] ?? "ioError", `file operation failed (exit ${code})`);
}

async function translated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FilesError) throw err;
    throw new FilesError("ioError", "file operation failed");
  }
}

// Vorspann jedes Skripts. $1 ist die Wurzel. `resolve ELTERN` löst einen Ordnerpfad ("a/b", leer = Wurzel) Teil für
// Teil mit realpath auf und setzt $D; jeder Zwischenschritt muss unter der Wurzel liegen (41), ein Zwischenschritt,
// der kein Ordner ist, gibt 45, Fehlendes 42. `set -f`: keine Dateinamen-Erweiterung bei der Aufteilung.
const PRELUDE = `set -eu
set -f
ROOT=$(realpath -e -- "$1") || exit 42
R=\${ROOT%/}
inside() { case "$1" in "$R"|"$R"/*) return 0;; esac; return 1; }
resolve() {
  D=$ROOT
  _ifs=$IFS
  IFS=/
  set -- $1
  IFS=$_ifs
  for p in "$@"; do
    if [ ! -d "$D" ]; then exit 45; fi
    N=$(realpath -e -- "$D/$p") || { if [ -e "$D/$p" ]; then exit 1; fi; exit 42; }
    D=$N
    inside "$D" || exit 41
  done
  if [ ! -d "$D" ]; then exit 45; fi
}
`;

// Eintrag: TYP\0GRÖSSE\0MTIME\0 (stat) bzw. zusätzlich NAME\0 (list); TYP f|d|l, sonst andere.
const FIND_FIELDS = "%y\\0%s\\0%T@\\0";

const LIST = `${PRELUDE}resolve "$2"
find "$D" -mindepth 1 -maxdepth 1 -printf '${FIND_FIELDS}%f\\0'
`;

// $3 leer = die Wurzel selbst
const STAT = `${PRELUDE}resolve "$2"
if [ -n "$3" ]; then
  T="$D/$3"
  if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
else
  T=$D
fi
find "$T" -maxdepth 0 -printf '${FIND_FIELDS}'
`;

// Gibt zuerst die Größe und eine Zeile aus, danach den Inhalt. Die Datei wird einmal geöffnet (Kennung 3) und danach
// geprüft, ob der Pfad noch auf dieselbe Datei zeigt.
const READ = `${PRELUDE}resolve "$2"
T="$D/$3"
REAL=$(realpath -e -- "$T") || { if [ -e "$T" ]; then exit 1; fi; exit 42; }
inside "$REAL" || exit 41
if [ -d "$REAL" ]; then exit 44; fi
[ -f "$REAL" ] || exit 1
exec 3<"$REAL" || exit 1
[ "$(realpath -e -- "$T" 2>/dev/null)" = "$REAL" ] || exit 1
SIZE=$(stat -c %s -- "$REAL") || exit 1
printf '%s\\n' "$SIZE"
exec head -c "$SIZE" <&3
`;

// Schreiben in drei Schritten: A prüft und legt die leere Teildatei an (gibt den aufgelösten Ordner aus), B nimmt den
// Inhalt entgegen, C prüft die Größe und setzt die Datei an ihren Platz. $5: 1 = überschreiben.
const WRITE_A = `${PRELUDE}resolve "$2"
T="$D/$3"
TMP="$D/$4"
if [ -e "$T" ] || [ -L "$T" ]; then
  if [ "$5" != 1 ]; then exit 43; fi
  if [ -d "$T" ] && [ ! -L "$T" ]; then exit 44; fi
fi
set -C
: > "$TMP"
printf '%s' "$D"
`;

// $1 ist die Wurzel (hier ungenutzt), $2 die Teildatei
const WRITE_B = `[ -f "$2" ] || exit 42
exec cat >> "$2"
`;

// ln -T legt den Namen nur an, wenn es ihn nicht gibt (atomar); ohne Hardlinks (z. B. FAT) bleibt die Prüfung davor.
const MOVE_NEW = (from: string, to: string) => `if ln -T -- "${from}" "${to}" 2>/dev/null; then
  rm -- "${from}" || { rm -f -- "${to}"; exit 1; }
else
  if [ -e "${to}" ] || [ -L "${to}" ]; then exit 43; fi
  mv -T -- "${from}" "${to}"
fi
`;

const WRITE_C = `${PRELUDE}resolve "$2"
T="$D/$3"
TMP="$D/$4"
if [ ! -f "$TMP" ] || [ -L "$TMP" ]; then exit 1; fi
[ "$(stat -c %s -- "$TMP")" = "$6" ] || exit 1
if [ "$5" = 1 ]; then
  if [ -f "$T" ] && [ ! -L "$T" ]; then chmod --reference="$T" -- "$TMP"; fi
  mv -T -- "$TMP" "$T"
else
  ${MOVE_NEW("$TMP", "$T")}fi
`;

const MKDIR = `${PRELUDE}resolve "$2"
T="$D/$3"
if [ -e "$T" ] || [ -L "$T" ]; then exit 43; fi
mkdir -- "$T"
`;

// $6: 1 = das Ziel liegt dem Namen nach unter der Quelle (nur für Ordner von Bedeutung)
const RENAME = `${PRELUDE}resolve "$2"
S="$D/$3"
if [ ! -e "$S" ] && [ ! -L "$S" ]; then exit 42; fi
SDIR=0
if [ -d "$S" ] && [ ! -L "$S" ]; then
  SDIR=1
  if [ "$6" = 1 ]; then exit 46; fi
fi
resolve "$4"
DD=$D
T="$DD/$5"
if [ "$SDIR" = 1 ]; then
  case "$DD" in "$S"|"$S"/*) exit 46;; esac
fi
if [ -f "$S" ] && [ ! -L "$S" ]; then
  ${MOVE_NEW("$S", "$T")}else
  if [ -e "$T" ] || [ -L "$T" ]; then exit 43; fi
  mv -T -- "$S" "$T"
fi
`;

const REMOVE = `${PRELUDE}resolve "$2"
T="$D/$3"
if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
rm -rf -- "$T"
`;

export interface RemoteFilesDeps {
  /** Führt einen Befehl auf dem Host aus (`ssh … 'BEFEHL'`). */
  exec(command: string): Promise<RunResult>;
  /** Startet einen Befehl mit Strömen. */
  spawn(command: string): SshProc;
  /** Absoluter Projektordner auf dem Host. */
  root(): Promise<string>;
  /** Höchstens so lange ohne Fortschritt warten (Standard 45 s; der ssh-Prozess hat darunter 30 s Leerlauf). */
  idleMs?: number;
}

const MAX_LIST_BYTES = 64 * 1024 * 1024;
const joinRel = (parts: string[]) => parts.join("/");

export function remoteFiles(deps: RemoteFilesDeps): SessionFiles {
  const idleMs = deps.idleMs ?? 45_000;
  const cmd = (script: string, ...args: string[]) => `sh -c ${shq(script)} sh ${args.map(shq).join(" ")}`;

  /** Bricht ab, wenn `p` zu lange nicht fertig wird (hängender ssh-Prozess). */
  function guard<T>(p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FilesError("ioError", "file operation timed out")), idleMs);
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  }

  async function run(script: string, ...args: string[]): Promise<string> {
    let r: RunResult;
    try {
      r = await guard(deps.exec(cmd(script, await deps.root(), ...args)));
    } catch (err) {
      throw err instanceof FilesError ? err : new FilesError("ioError", "could not run the command");
    }
    if (r.code !== 0) throw exitError(r.code);
    return r.stdout;
  }

  async function start(script: string, ...args: string[]): Promise<SshProc> {
    const root = await deps.root();
    try {
      return deps.spawn(cmd(script, root, ...args));
    } catch {
      throw new FilesError("ioError", "could not run the command");
    }
  }

  /** Liest stdout ganz und wartet auf das Ende des Prozesses. */
  async function collect(proc: SshProc): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      await guard(
        (async () => {
          for await (const c of proc.stdout) {
            size += (c as Buffer).length;
            if (size > MAX_LIST_BYTES) throw new FilesError("tooLarge", "output is too large");
            chunks.push(c as Buffer);
          }
        })(),
      );
    } catch (err) {
      proc.kill();
      throw err instanceof FilesError ? err : new FilesError("ioError", "file operation failed");
    }
    const code = await guard(proc.exit).catch((err) => {
      proc.kill();
      throw err;
    });
    if (code !== 0) throw exitError(code);
    return Buffer.concat(chunks);
  }

  function locate(rel: string[]): { parent: string; name: string } {
    if (rel.length === 0) throw new FilesError("rootForbidden", "not allowed for the project folder itself");
    rel.forEach(parseName);
    return { parent: joinRel(rel.slice(0, -1)), name: rel[rel.length - 1] };
  }

  /** Wie `locate`, für neu entstehende Namen: Teildatei-Namen blendet die Liste aus, sie wären danach unsichtbar. */
  function locateNew(rel: string[]) {
    if (rel.length > 0 && isPartName(rel[rel.length - 1])) throw new FilesError("invalidName", "name is reserved");
    return locate(rel);
  }

  const toType = (y: string): FileEntry["type"] => (y === "f" ? "file" : y === "d" ? "dir" : y === "l" ? "link" : "other");
  const entryOf = (name: string, [y, size, mtime]: string[]): FileEntry => ({
    name,
    type: toType(y),
    size: Number(size),
    mtime: Math.round(parseFloat(mtime) * 1000),
  });

  /**
   * Liest die erste Zeile von stdout (die Größe) und liefert danach den Inhalt als Strom. Fehler des Skripts vor der
   * ersten Zeile lehnen ab; Fehler danach (Exit-Code ≠ 0 am Ende, Abbruch) beenden den Strom mit einem Fehler.
   */
  function openRead(proc: SshProc): Promise<{ size: number; stream: Readable }> {
    return guard(
      new Promise((resolve, reject) => {
        const out = new PassThrough();
        const stdout = proc.stdout;
        let buf = Buffer.alloc(0);
        let header = false;
        let finished = false;
        const fail = (err: FilesError) => (header ? out.destroy(err) : reject(err));
        const finish = async () => {
          if (finished) return;
          finished = true;
          const code = await proc.exit;
          if (code !== 0) return fail(exitError(code));
          if (!header) return fail(new FilesError("ioError", "unexpected answer"));
          if (!out.destroyed) out.end();
        };
        stdout.on("data", (chunk: Buffer) => {
          if (header) {
            if (!out.write(chunk)) {
              stdout.pause();
              out.once("drain", () => stdout.resume());
            }
            return;
          }
          buf = Buffer.concat([buf, chunk]);
          const nl = buf.indexOf(10);
          if (nl < 0) {
            if (buf.length > 64) fail(new FilesError("ioError", "unexpected answer"));
            return;
          }
          const size = Number(buf.subarray(0, nl).toString());
          if (!Number.isSafeInteger(size) || size < 0) return fail(new FilesError("ioError", "unexpected answer"));
          header = true;
          resolve({ size, stream: out });
          if (buf.length > nl + 1) out.write(buf.subarray(nl + 1));
        });
        stdout.once("end", finish);
        stdout.once("close", finish);
        stdout.once("error", () => {
          finished = true;
          fail(new FilesError("ioError", "file operation failed"));
        });
        out.once("close", () => {
          if (!finished) proc.kill();
        });
      }),
    );
  }

  /** Schreibt den Strom in `proc.stdin`; gibt die Zahl der Bytes zurück. */
  async function pump(stream: Readable, proc: SshProc, maxBytes: number): Promise<number> {
    const stdin = proc.stdin;
    stdin.on("error", () => {}); // das Ergebnis kommt über `exit` bzw. den Rückruf von write
    let writing = true;
    // Endet der Prozess, während noch Daten fließen, ist das ein Fehler (zu früh beendet, ssh getrennt).
    const gone = proc.exit.then((code) => {
      if (writing) throw exitError(code === 0 ? 1 : code);
    });
    gone.catch(() => {});
    let size = 0;
    try {
      // Der Strom wird bei einem Abbruch nicht zerstört: Beim Hochladen hängt daran die Verbindung,
      // über die der Aufrufer noch antworten muss.
      for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
        const buf: Buffer = Buffer.from(chunk);
        size += buf.length;
        if (size > maxBytes) throw new FilesError("tooLarge", "file is too large");
        await guard(
          Promise.race([
            new Promise<void>((resolve, reject) => {
              stdin.write(buf, (err) => (err ? reject(new FilesError("ioError", "file operation failed")) : resolve()));
            }),
            gone,
          ]),
        );
      }
      stdin.end();
      const code = await guard(proc.exit);
      if (code !== 0) throw exitError(code);
    } finally {
      writing = false;
    }
    return size;
  }

  const files: SessionFiles = {
    list: (rel) =>
      translated(async () => {
        rel.forEach(parseName);
        const out = (await collect(await start(LIST, joinRel(rel)))).toString("utf8");
        const f = out.split("\0");
        f.pop(); // nach dem letzten Feld ist der Rest leer
        if (f.length % 4 !== 0) throw new FilesError("ioError", "unexpected answer");
        const names: string[] = [];
        const entries: FileEntry[] = [];
        for (let i = 0; i < f.length; i += 4) {
          const name = f[i + 3];
          if (isPartName(name)) continue;
          names.push(name);
          // U+FFFD: der Name ist kein gültiges UTF-8 und ließe sich nicht wieder ansprechen.
          if (!name.includes("\uFFFD") && isAddressable(name)) entries.push(entryOf(name, f.slice(i, i + 3)));
        }
        entries.sort(byTypeAndName);
        return { entries, skipped: names.length - entries.length };
      }),

    stat: (rel) =>
      translated(async () => {
        const { parent, name } = rel.length === 0 ? { parent: "", name: "" } : locate(rel);
        const f = (await run(STAT, parent, name)).split("\0");
        if (f.length < 3) throw new FilesError("ioError", "unexpected answer");
        return entryOf(name, f);
      }),

    read: (rel) =>
      translated(async () => {
        const { parent, name } = locate(rel);
        const proc = await start(READ, parent, name);
        try {
          return await openRead(proc);
        } catch (err) {
          proc.kill();
          throw err;
        }
      }),

    write(rel, stream, { overwrite, maxBytes }) {
      // Ein Fehler des Stroms vor Beginn des Lesens wäre sonst unbehandelt; das Lesen unten meldet ihn trotzdem.
      stream.on("error", () => {});
      return translated(async () => {
        const { parent, name } = locateNew(rel);
        const tmpName = partName(name);
        const flag = overwrite ? "1" : "0";
        const dir = await run(WRITE_A, parent, name, tmpName, flag);
        if (!/^\/[^\0\n]*$/.test(dir)) throw new FilesError("ioError", "unexpected answer");
        const tmp = `${dir}/${tmpName}`;
        let proc: SshProc | undefined;
        try {
          proc = await start(WRITE_B, tmp);
          const size = await pump(stream, proc, maxBytes);
          await run(WRITE_C, parent, name, tmpName, flag, String(size));
          return { size };
        } catch (err) {
          proc?.kill();
          // Erst warten, bis der Schreiber beendet ist, sonst könnte er die Teildatei nach dem Löschen neu anlegen.
          if (proc) await Promise.race([proc.exit, new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
          await deps.exec(`rm -f -- ${shq(tmp)}`).catch(() => {});
          throw err;
        }
      });
    },

    mkdir: (rel) =>
      translated(async () => {
        const { parent, name } = locateNew(rel);
        await run(MKDIR, parent, name);
      }),

    rename: (from, to) =>
      translated(async () => {
        const src = locate(from);
        const dst = locateNew(to);
        const lexicallyInside = to.length > from.length && from.every((p, i) => p === to[i]);
        await run(RENAME, src.parent, src.name, dst.parent, dst.name, lexicallyInside ? "1" : "0");
      }),

    remove: (rel) =>
      translated(async () => {
        const { parent, name } = locate(rel);
        await run(REMOVE, parent, name);
      }),

    archive() {
      // Task 6
      throw new FilesError("ioError", "not implemented");
    },
  };
  return files;
}
