import { PassThrough, type Readable } from "node:stream";
import { FILES_IDLE_MS, FilesError, isPartName, parseName, type FilesErrorCode } from "./filesPath.js";
import { byTypeAndName, isAddressable, partName } from "./localFiles.js";
import { ARCHIVE_LIMITS, type ArchiveLimits, type FileEntry, type SessionFiles } from "./sessionTargets.js";
import { shq, type RunResult, type SshProc } from "./ssh.js";
import { readTarEntries, zipStream, ZIP_MAX_ENTRIES, type TarEntry, type ZipItem } from "./zip.js";

// Dateischicht des Datei-Explorers für den Projektordner einer Session auf einem Fremdhost (Linux mit POSIX-sh und
// GNU-Werkzeugen (die Rust-Coreutils von Ubuntu 26.04 unterstützen stat -c, realpath -e/-m, ln -T und mv -T ebenfalls, findutils bleibt GNU;
// Meldungstexte und der Exit-Code von mv -n werden nie ausgewertet, entschieden wird nach Exit-Code oder Dateisystemzustand): realpath, find -printf/-ignore_readdir_race, stat -c/-L, ln -T, mv -T, chmod, head -c, kill und sleep
// für die Frist beim Öffnen, dazu /proc, über das die geöffnete Datei geprüft wird; BusyBox-Hosts und Hosts ohne /proc
// scheitern mit ioError). Dieselben Regeln wie `localFiles`:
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
  // Nur von `rename`: Fehler im Ziel, die der Server schon kennt und erst nach den Prüfungen der Quelle meldet
  47: "rootForbidden",
  48: "invalidName",
};

/** Übersetzt den Exit-Code eines Skripts oder von ssh; Texte enthalten nie Pfade oder Host. */
function exitError(code: number | null, stderr = ""): FilesError {
  if (code === 255) return new FilesError("hostUnreachable", "the host is not reachable");
  if (code === null) return new FilesError("ioError", "file operation timed out");
  const reason = reasonOf(code, stderr);
  return new FilesError(EXIT_CODES[code] ?? "ioError", `file operation failed (exit ${code}${reason ? `: ${reason}` : ""})`);
}

// Der Grund steht nur im Log (der Browser bekommt einen festen Text). Aus der Meldung des Hosts wird nie Text übernommen,
// sondern nur ein Werkzeugname und eine Art von Fehler aus festen Listen; so gelangen weder Pfade noch Adressen noch
// Schlüsselmaterial ins Log, und ein Host ohne GNU-Werkzeuge oder ohne tar lässt sich von einem Rechteproblem unterscheiden.
const REASON_TOOLS = ["sh", "tar", "find", "stat", "realpath", "head", "ln", "mv", "rm", "cat", "chmod", "mkdir", "sleep", "kill", "sed", "cut", "readlink", "printf"];
const REASON_PHRASES = [
  "command not found",
  "not found",
  "Permission denied",
  "No such file or directory",
  "Operation not permitted",
  "Read-only file system",
  "No space left on device",
  "unrecognized option",
  "invalid option",
  "illegal option",
  "Is a directory",
  "Not a directory",
  "Too many open files",
  "Cannot allocate memory",
];
function reasonOf(code: number, stderr: string): string {
  if (code === 127) return "tool missing on host";
  const line = stderr.split("\n").find((l) => l.trim()) ?? "";
  const phrase = REASON_PHRASES.find((p) => line.toLowerCase().includes(p.toLowerCase()));
  if (!phrase) return "";
  // Hinter „sh:“ (dash: „sh: 1: realpath: not found“) steht oft das eigentliche Werkzeug: Das nennt der Grund, „sh“ nur, wenn nichts folgt.
  const words = line.split(/[:\s]+/).filter((w) => REASON_TOOLS.includes(w));
  const tool = words.find((w) => w !== "sh") ?? words[0];
  return (tool ? `${tool}: ${phrase}` : phrase).slice(0, 100);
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
// `rp PFAD` setzt $RP auf den aufgelösten Pfad. `$(…)` schnitte Zeilenumbrüche am Ende ab (ein Ordner `x\n` wäre dann
// `x`, womöglich ein Symlink nach draußen); darum hängt ein Wächterzeichen an und es fällt genau ein Zeilenumbruch weg.
const PRELUDE = `set -eu
set -f
unset TAR_OPTIONS TAPE
# PATH nur aus absoluten Einträgen: Ein leerer oder relativer Eintrag (".") ließe ein Programm aus dem aktuellen Ordner laufen,
# etwa eine im Projekt abgelegte Datei namens stat oder tar. Ohne einen einzigen absoluten Eintrag gilt /usr/bin:/bin.
_P=
_ifs=$IFS
IFS=:
for _d in \${PATH:-}; do
  case "$_d" in /*) _P="$_P\${_P:+:}$_d";; esac
done
IFS=$_ifs
PATH=\${_P:-/usr/bin:/bin}
export PATH
NL=$(printf '\\nx')
NL=\${NL%x}
rp() {
  RP=$(realpath -e -- "$1" && printf x) || return 1
  RP=\${RP%x}
  RP=\${RP%"$NL"}
}
inside() { case "$1" in "$R"|"$R"/*) return 0;; esac; return 1; }
# Warum ließ sich ein Pfad nicht auflösen? Nach dem Zustand, nicht nach Meldungen (die unterscheiden sich je Werkzeug): Der
# nächste vorhandene Vorfahre entscheidet. Ein Symlink wird bis zu seinem Ziel verfolgt (dasselbe Verfahren, höchstens 20 Schritte, sonst ioError), ist der
# Vorfahre kein Ordner 45, fehlt ihm das Suchrecht oder existiert der Pfad doch (Rechte, Schleife) ioError (1).
rpfail() {
  Q=$1
  RPN=$((\${RPN:-0} + 1))
  if [ "$RPN" -gt 20 ]; then exit 1; fi
  if [ -e "$Q" ]; then exit 1; fi
  while [ ! -e "$Q" ]; do
    if [ -L "$Q" ]; then
      TG=$(readlink -- "$Q") || exit 1
      case "$TG" in /*) ;; *) TG=\${Q%/*}/$TG;; esac
      rpfail "$TG"
    fi
    case "$Q" in
      */*) Q=\${Q%/*}; if [ -z "$Q" ]; then Q=/; fi;;
      *) exit 1;;
    esac
  done
  if [ ! -d "$Q" ]; then exit 45; fi
  if [ ! -x "$Q" ]; then exit 1; fi
  exit 42
}
rp "$1" || rpfail "$1"
ROOT=$RP
R=\${ROOT%/}
# Ohne Suchrecht im Ordner lässt sich nichts darin ansprechen: ioError, wie lokal (nicht notFound).
searchable() { if [ ! -x "$D" ]; then exit 1; fi; }
resolve() {
  D=$ROOT
  _ifs=$IFS
  IFS=/
  set -- $1
  IFS=$_ifs
  for p in "$@"; do
    if [ ! -d "$D" ]; then exit 45; fi
    searchable
    rp "$D/$p" || rpfail "$D/$p"
    D=$RP
    inside "$D" || exit 41
  done
  if [ ! -d "$D" ]; then exit 45; fi
}
`;

// Eintrag: TYP\0GRÖSSE\0MTIME\0 (stat) bzw. zusätzlich NAME\0 (list); TYP f|d|l, sonst andere.
const FIND_FIELDS = "%y\\0%s\\0%T@\\0";

const LIST = `${PRELUDE}resolve "$2"
find "$D" -ignore_readdir_race -mindepth 1 -maxdepth 1 -printf '${FIND_FIELDS}%f\\0'
`;

// $3 leer = die Wurzel selbst
const STAT = `${PRELUDE}resolve "$2"
if [ -n "$3" ]; then
  searchable
  T="$D/$3"
  if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
else
  T=$D
fi
find "$T" -maxdepth 0 -printf '${FIND_FIELDS}'
`;

// Gibt zuerst die Größe und eine Zeile aus, danach den Inhalt. Die Datei wird einmal geöffnet (Kennung 3); geprüft wird
// danach die geöffnete Datei selbst (Pfad, Art und Größe über /proc/self/fd/3), nicht noch einmal der Pfad. Ohne /proc
// scheitert das Lesen mit ioError (fail closed).
export const READ = `${PRELUDE}resolve "$2"
searchable
T="$D/$3"
rp "$T" || rpfail "$T"
REAL=$RP
inside "$REAL" || exit 41
if [ -d "$REAL" ]; then exit 44; fi
[ -f "$REAL" ] || exit 1
# Wurde die Datei inzwischen durch eine FIFO ersetzt, blockiert das Öffnen. Ein Wächter beendet das Skript dann nach
# $4 Sekunden: Das TERM-Signal unterbricht das Öffnen, die Falle beendet das Skript mit eigenem Code (49 bzw. in dash 2,
# beides ioError; ohne Falle käme über ssh womöglich 255 = „Host nicht erreichbar“; praktisch nie 255, nur wenn die Hauptshell zwischen Start des Wächters und trap die ganze Frist stillsteht). Der Wächter zählt in kurzen Schritten,
# damit nach dem Öffnen kein langer sleep zurückbleibt (er endet auch selbst, sobald Kennung 3 offen ist). Reihenfolge wichtig:
# Die Falle kommt erst NACH dem Start des Wächters (sonst erbt er sie, und dash verliert ein früh eintreffendes kill), und nach
# dem Öffnen wird der Wächter beendet UND abgewartet (wait): Danach kann er nie mehr ein Signal an diese PID schicken.
( i=0; max=$(( $4 * 5 )); while [ "$i" -lt "$max" ]; do sleep 0.2; if [ -e /proc/$$/fd/3 ]; then exit 0; fi; i=$((i+1)); done; kill -TERM $$ ) >/dev/null 2>&1 </dev/null &
WD=$!
trap 'exit 49' TERM
exec 3<"$REAL" || exit 1
kill "$WD" 2>/dev/null || true
wait "$WD" 2>/dev/null || true
trap - TERM
rp /proc/self/fd/3 2>/dev/null || exit 1
inside "$RP" || exit 41
STF=$(stat -L -c '%f %s' /proc/self/fd/3) || exit 1
if [ $(( 0x\${STF% *} & 0170000 )) -ne 32768 ]; then exit 1; fi
SIZE=\${STF#* }
# /proc meldet 0, obwohl Inhalt da ist: lieber ein Fehler als still eine leere Datei.
if [ "$SIZE" = 0 ] && [ -n "$(head -c 1 <&3 | sed 's/.*/x/')" ]; then exit 1; fi
printf '%s\\n' "$SIZE"
exec head -c "$SIZE" <&3
`;

// Schreiben in drei Schritten, jeder löst den Ordner neu auf und prüft ihn gegen die Wurzel: A prüft und legt die leere,
// private Teildatei an (0600, damit auch beim Überschreiben einer privaten Datei nichts durchsickert), B nimmt den Inhalt
// entgegen, C prüft die Größe, setzt die Rechte und die Datei an ihren Platz. $5: 1 = überschreiben.
const WRITE_A = `${PRELUDE}resolve "$2"
searchable
T="$D/$3"
TMP="$D/$4"
if [ -e "$T" ] || [ -L "$T" ]; then
  if [ "$5" != 1 ]; then exit 43; fi
  if [ -d "$T" ] && [ ! -L "$T" ]; then exit 44; fi
fi
umask 077
set -C
: > "$TMP"
`;

// $2 Ordner, $3 Teildatei
const WRITE_B = `${PRELUDE}resolve "$2"
searchable
TMP="$D/$3"
if [ ! -f "$TMP" ] || [ -L "$TMP" ]; then exit 42; fi
exec cat >> "$TMP"
`;

// Räumt die Teildatei weg (nach Fehlern); löst den Ordner neu auf, der Name der Teildatei steht schon vorher fest.
const CLEAN = `${PRELUDE}resolve "$2"
searchable
rm -f -- "$D/$3"
`;

// ln -T legt den Namen nur an, wenn es ihn nicht gibt (atomar). Entschieden wird nie nach dem Text oder dem Exit-Code eines
// Werkzeugs (die Meldungen unterscheiden sich, etwa bei den Rust-Coreutils von Ubuntu, und `mv -n` meldet je nach Version 0,
// auch wenn es nichts bewegt), sondern nach dem Zustand: Scheitert ln und das Ziel ist da, ist es 43. Fehlt das Ziel, bleibt
// der Rückfall für Dateisysteme ohne Hardlinks: `mv -n -T` (überschreibt nie) und danach die Prüfung, ob die Quelle weg ist.
// Ist sie noch da, hat nichts stattgefunden: 43, wenn das Ziel inzwischen existiert, sonst ein ioError (1).
const MOVE_NEW = (from: string, to: string) => `if ln -T -- "${from}" "${to}" >/dev/null 2>&1; then
  rm -- "${from}" || { rm -f -- "${to}"; exit 1; }
else
  if [ -e "${to}" ] || [ -L "${to}" ]; then exit 43; fi
  mv -n -T -- "${from}" "${to}" >/dev/null 2>&1 || true
  if [ -e "${from}" ] || [ -L "${from}" ]; then
    if [ -e "${to}" ] || [ -L "${to}" ]; then exit 43; fi
    exit 1
  fi
fi
`;

const WRITE_C = `${PRELUDE}resolve "$2"
searchable
T="$D/$3"
TMP="$D/$4"
if [ ! -f "$TMP" ] || [ -L "$TMP" ]; then exit 1; fi
[ "$(stat -c %s -- "$TMP")" = "$6" ] || exit 1
if [ "$5" = 1 ] && [ -f "$T" ] && [ ! -L "$T" ]; then
  M=$(( 0x$(stat -c %f -- "$T") & 0777 ))
else
  M=$(( 0666 & ~$(umask) ))
fi
chmod "$(printf '%o' "$M")" -- "$TMP"
if [ "$5" = 1 ]; then
  mv -T -- "$TMP" "$T"
else
  ${MOVE_NEW("$TMP", "$T")}fi
`;

const MKDIR = `${PRELUDE}resolve "$2"
searchable
T="$D/$3"
if [ -e "$T" ] || [ -L "$T" ]; then exit 43; fi
mkdir -- "$T"
`;

// $6: 1 = das Ziel liegt dem Namen nach unter der Quelle (nur für Ordner von Bedeutung). $7: Fehlercode für das Ziel (0 =
// keiner), wird erst nach den Prüfungen der Quelle gemeldet, in derselben Reihenfolge wie lokal.
const RENAME = `${PRELUDE}resolve "$2"
searchable
S="$D/$3"
if [ ! -e "$S" ] && [ ! -L "$S" ]; then exit 42; fi
SDIR=0
if [ -d "$S" ] && [ ! -L "$S" ]; then
  SDIR=1
  if [ "$6" = 1 ]; then exit 46; fi
fi
if [ "$7" != 0 ]; then exit "$7"; fi
resolve "$4"
searchable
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

// -v: Die Ausgabe ist der Lebenszeichen-Strom, an dem der Server erkennt, dass ein großes Löschen vorankommt.
const REMOVE = `${PRELUDE}resolve "$2"
searchable
T="$D/$3"
if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
rm -rfv -- "$T"
`;

// Listet für das ZIP die Auswahl. Die Pfade der Auswahl kommen zeilenweise über stdin (Teile enthalten nie einen
// Zeilenumbruch, parseRel). Je Eintrag der Auswahl: eine Markierung `=` und dann je Fund 5 Felder: r|u (lesbar oder nicht),
// Typ, Größe, mtime, Pfad unter dem Eintrag (leer = der Eintrag selbst). find folgt keinem Symlink; die Eltern des
// Eintrags liegen nach `resolve` unter der Wurzel. Ein nicht lesbarer Ordner lässt find mit Exit 1 enden (ioError).
const ARCHIVE_LIST = `${PRELUDE}while IFS= read -r REL; do
  case "$REL" in
    */*) P=\${REL%/*}; N=\${REL##*/};;
    *) P=; N=$REL;;
  esac
  resolve "$P"
  searchable
  T="$D/$N"
  if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
  printf '=\\0\\0\\0\\0\\0'
  find "$T" -ignore_readdir_race \\( -readable -printf 'r\\0' -o -printf 'u\\0' \\) -printf '${FIND_FIELDS}%P\\0' </dev/null
done
`;

// Packt die Dateien, in Läufen von tar. stdin (Zeilen, Namen enthalten nie einen Zeilenumbruch): `T` beendet einen Lauf,
// `D ORDNER` (relativ zur Wurzel, leer = Wurzel) öffnet einen Ordner dieses Laufs, `F NAME` fügt dem zuletzt geöffneten Ordner
// eine Datei hinzu. Jeder Ordner wird EINMAL geöffnet (eigene Kennung ab 4) und gegen die Wurzel geprüft: `cd -P` über
// /proc/self/fd/N setzt $PWD auf den wirklichen Pfad des geöffneten Ordners (ohne neuen Prozess), und der muss unter der Wurzel
// liegen (sonst 41; ein Nicht-Ordner 45). Das Öffnen folgt Symlinks, geprüft wird aber das Ergebnis, also der geöffnete Ordner
// selbst, nicht der Pfad davor. Gepackt wird aus genau diesem Ordner (`-C /proc/self/fd/N`); ein Elternordner, der später
// gegen einen Symlink getauscht wird, ändert daran nichts. Das letzte Teil folgt tar nie (kein -h, O_NOFOLLOW; ein Symlink,
// Ordner oder eine FIFO an dieser Stelle wird als solcher archiviert, der Leser lehnt ihn ab). Mehrere Ordner teilen sich
// einen tar-Lauf (höchstens 6 offene Kennungen 4 bis 9, denn dash kennt nur einstellige, und 500 Namen; der Server gibt das vor), das spart den Start von tar je Ordner.
// --no-recursion: nur genau diese Namen, mit „./“ davor (kein Name wird zur Option); --hard-dereference: Hardlinks mit
// vollem Inhalt; --no-unquote: Namen werden nicht umgedeutet; -b 1: kein Auffüllen, jeder Lauf endet nach zwei Nullblöcken;
// -f -: immer nach stdout (eine gesetzte TAPE-Variable des Hosts darf nichts umlenken, TAR_OPTIONS ebenso, beide sind
// im Vorspann gelöscht). Kein --ignore-failed-read: Gelöschtes, nicht Lesbares, Gekürztes oder Gewachsenes lässt tar mit
// Exit ≠ 0 enden (set -e), und das Skript bricht ab.
export const ARCHIVE_TAR = `${PRELUDE}# Kein eval: feste Umleitungen je Kennung, der Ordnername steht immer in Anführungszeichen und wird nie als Code gelesen.
# Öffnen mit Frist (wie READ): Ersetzt jemand einen Ordner nach der Prüfung durch eine FIFO, blockiert das Öffnen. Der Wächter
# beendet das Skript dann nach $2 Sekunden mit Code 49 (ioError; praktisch nie 255 = „Host nicht erreichbar“, nur wenn die Hauptshell zwischen Start des Wächters und trap die ganze Frist stillsteht); ohne ihn bliebe die
# entfernte Shell nach dem Ende der ssh-Verbindung hängen. Der Wächter zählt in kurzen Schritten und endet selbst, sobald
# die Kennung offen ist. Die Falle wird erst nach dem Start des Wächters gesetzt (sonst erbt er sie, und dash verliert ein früh
# eintreffendes kill), und nach dem Öffnen wird der Wächter beendet und abgewartet (wait): Er kann danach nie mehr ein
# Signal schicken, auch nicht an eine wiederverwendete PID, wenn die Kennung längst wieder geschlossen ist.
OPEN_SEC=$2
guardedopen() {
  ( i=0; max=$(( OPEN_SEC * 5 )); while [ "$i" -lt "$max" ]; do sleep 0.2; if [ -e /proc/$$/fd/$1 ]; then exit 0; fi; i=$((i+1)); done; kill -TERM $$ ) >/dev/null 2>&1 </dev/null &
  WD=$!
  trap 'exit 49' TERM
  openfd "$1"
  kill "$WD" 2>/dev/null || true
  wait "$WD" 2>/dev/null || true
  trap - TERM
}
openfd() {
  case "$1" in
    4) exec 4<"$DIR";;
    5) exec 5<"$DIR";;
    6) exec 6<"$DIR";;
    7) exec 7<"$DIR";;
    8) exec 8<"$DIR";;
    9) exec 9<"$DIR";;
    *) exit 1;;
  esac
}
closefd() {
  case "$1" in
    4) exec 4<&-;;
    5) exec 5<&-;;
    6) exec 6<&-;;
    7) exec 7<&-;;
    8) exec 8<&-;;
    9) exec 9<&-;;
  esac
}
ARGS=
NF=0
NFD=0
flush() {
  if [ "$NF" -gt 0 ]; then
    _ifs=$IFS
    IFS=$NL
    set -- $ARGS
    IFS=$_ifs
    ARGS=
    NF=0
    # Nicht aus einem Projektordner starten: Ein leerer oder „.“-Eintrag im PATH des Hosts fände sonst ein Programm namens tar darin.
    cd /
    tar -c --no-recursion --hard-dereference --no-unquote --format=gnu -b 1 -f - "$@" </dev/null
  fi
  while [ "$NFD" -gt 0 ]; do
    closefd $((NFD + 3))
    NFD=$((NFD - 1))
  done
  ARGS=
  NF=0
  cd /
}
while IFS= read -r LINE; do
  case "$LINE" in
    T) flush;;
    "D "*)
      cd / # nie aus dem vorigen Projektordner heraus weiterarbeiten (alle Pfade unten sind absolut)
      FD=$((NFD + 4))
      NFD=$((NFD + 1))
      REL=\${LINE#D }
      DIR=$ROOT
      if [ -n "$REL" ]; then DIR=$R/$REL; fi
      # Kein Ordner mehr? Dann gar nicht erst öffnen (eine FIFO an der Stelle ließe das Öffnen hängen). Die Fehler wie sonst:
      # fehlt der Pfad 42, ist es kein Ordner 45, sonst (keine Rechte) 1. Ein Rest-Rennen bis zum Öffnen bleibt ein ioError.
      if [ ! -d "$DIR" ]; then
        if [ -e "$DIR" ]; then exit 45; fi
        rpfail "$DIR"
      fi
      guardedopen "$FD"
      cd -P /proc/self/fd/$FD || exit 1
      inside "$PWD" || exit 41
      ARGS="$ARGS\${ARGS:+$NL}-C$NL/proc/self/fd/$FD";;
    "F "*)
      ARGS="$ARGS$NL./\${LINE#F }"
      NF=$((NF + 1));;
    *) exit 1;;
  esac
done
flush
`;

// Mehrere Pfade in einem Aufruf (stdin, ein Pfad je Zeile, Teile enthalten nie einen Zeilenumbruch). Je Pfad dieselben
// Prüfungen wie REMOVE (Eltern gegen die Wurzel aufgelöst, das letzte Teil nie verfolgt, Fehlendes 42); nach jedem
// gelöschten Pfad ein NUL-Byte als Meldung. Beim ersten Fehler endet das Skript (set -e) mit dessen Code. Die Ausgabe von
// rm -v ist wie bei REMOVE nur das Lebenszeichen.
const REMOVE_MANY = `${PRELUDE}while IFS= read -r REL; do
  case "$REL" in
    */*) P=\${REL%/*}; N=\${REL##*/};;
    *) P=; N=$REL;;
  esac
  resolve "$P"
  searchable
  T="$D/$N"
  if [ ! -e "$T" ] && [ ! -L "$T" ]; then exit 42; fi
  rm -rfv -- "$T"
  printf '\\0'
done
`;

export interface RemoteFilesDeps {
  /** Führt einen Befehl auf dem Host aus (`ssh … 'BEFEHL'`). */
  exec(command: string): Promise<RunResult>;
  /** Startet einen Befehl mit Strömen. */
  spawn(command: string): SshProc;
  /** Absoluter Projektordner auf dem Host. */
  root(): Promise<string>;
  /** Höchstens so lange ohne Fortschritt warten (Standard `FILES_IDLE_MS`, 60 s wie der Server; der ssh-Prozess hat denselben Leerlauf). */
  idleMs?: number;
  /** Frist in Sekunden für das Öffnen einer Datei beim Lesen (Standard 5), gegen eine FIFO, die den Platz der Datei einnimmt. */
  openTimeoutSec?: number;
  /** Gesamtfrist für das Auflisten einer Auswahl (Standard 10 Minuten), letzte Absicherung neben dem Leerlauf. */
  listMaxMs?: number;
}

// ignoreBOM: Ein BOM am Anfang gehört zum Namen.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_LIST_BYTES = 64 * 1024 * 1024;
// Obergrenzen für die Liste einer Auswahl (archivePlan); ein Host darf nicht unbegrenzt Speicher binden. Ein Feld ist ein
// Pfad (höchstens ~4 KiB, 8 KiB mit Reserve). Aufträge: 5000 Dateien, höchstens 65535 Einträge; gezählt wird jeder Fund,
// auch übersprungene, bis 4 × 65535. Insgesamt höchstens 64 MiB (MAX_LIST_BYTES), das deckt 65535 Funde mit 1 KiB Pfad.
// Wer darüber liegt, bekommt `tooLarge`.
const MAX_LIST_FIELD = 8 * 1024;
// Auflistung eines Ordners (`list`): höchstens 100 000 Einträge zu je 4 Feldern (Art, Größe, Zeit, Name), ein Feld höchstens
// MAX_LIST_FIELD, insgesamt 32 MiB (100 000 Einträge mit Namen bis 255 Byte). Gezählt wird beim Lesen: ein Host, der Millionen
// leerer Felder schickt, bindet so keinen Speicher. Wer darüber liegt, bekommt `tooManyEntries`.
const MAX_DIR_ENTRIES = 100_000;
const MAX_DIR_FIELDS = 4 * MAX_DIR_ENTRIES;
const MAX_DIR_LIST_BYTES = 32 * 1024 * 1024;
// Die Zerlegung gibt nach so vielen Feldern den Event-Loop frei.
const PARSE_SLICE = 50_000;
const MAX_LIST_RECORDS = 4 * ZIP_MAX_ENTRIES;
/** Wie `Promise.race` mit einer Frist, aber der Zeitgeber bleibt nicht zurück, wenn `p` früher fertig ist. */
function withTimeout<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}
const joinRel = (parts: string[]) => parts.join("/");

/** Fehler zu einem Exit-Code eines gestarteten Prozesses, mit dem Grund aus seiner Fehlerausgabe (kurz abgewartet). */
async function failure(proc: SshProc, code: number | null): Promise<FilesError> {
  return exitError(code, code === null ? "" : await withTimeout(proc.stderr, 500, ""));
}

export function remoteFiles(deps: RemoteFilesDeps): SessionFiles {
  const idleMs = deps.idleMs ?? FILES_IDLE_MS;
  const cmd = (script: string, ...args: string[]) => `sh -c ${shq(script)} sh ${args.map(shq).join(" ")}`;

  /** Bricht ab, wenn `p` zu lange nicht fertig wird (hängender ssh-Prozess). */
  function guard<T>(p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FilesError("ioError", "file operation timed out")), idleMs);
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  }

  /** Wirft nur, wenn der Befehl gar nicht lief oder nicht rechtzeitig antwortete; das Ergebnis des Skripts steht in `code`. */
  async function runRaw(script: string, ...args: string[]): Promise<RunResult> {
    try {
      return await guard(deps.exec(cmd(script, await deps.root(), ...args)));
    } catch (err) {
      throw err instanceof FilesError ? err : new FilesError("ioError", "could not run the command");
    }
  }

  async function run(script: string, ...args: string[]): Promise<string> {
    const r = await runRaw(script, ...args);
    if (r.code !== 0) throw exitError(r.code, r.stderr);
    return r.stdout;
  }

  /** Wartet auf das Ende des Prozesses und wirft bei Exit ≠ 0. Gilt als hängend, wenn `idleMs` nichts mehr auf stdout kommt. */
  async function finishByActivity(proc: SshProc, onChunk?: (chunk: Buffer) => void): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let fire!: (err: Error) => void;
    const idle = new Promise<never>((_, reject) => (fire = reject));
    idle.catch(() => {});
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fire(new FilesError("ioError", "file operation timed out")), idleMs);
    };
    arm();
    try {
      await Promise.race([
        (async () => {
          for await (const chunk of proc.stdout) {
            arm();
            onChunk?.(chunk as Buffer);
          }
          const code = await proc.exit;
          if (code !== 0) throw await failure(proc, code);
        })(),
        idle,
      ]);
    } catch (err) {
      proc.kill();
      throw err instanceof FilesError ? err : new FilesError("ioError", "file operation failed");
    } finally {
      clearTimeout(timer);
    }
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
  async function collect(proc: SshProc, limits?: { maxBytes: number; maxFields: number; maxField: number }): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    let fields = 0;
    let fieldLen = 0; // Länge des laufenden Feldes (kann über Chunk-Grenzen gehen)
    try {
      await guard(
        (async () => {
          for await (const c of proc.stdout) {
            const buf = c as Buffer;
            size += buf.length;
            if (size > (limits?.maxBytes ?? MAX_LIST_BYTES)) throw new FilesError(limits ? "tooManyEntries" : "tooLarge", "output is too large");
            if (limits) {
              // Felder zählen, ohne Objekte je Feld anzulegen.
              for (let from = 0; ; ) {
                const nul = buf.indexOf(0, from);
                if (nul < 0) {
                  fieldLen += buf.length - from;
                  break;
                }
                fieldLen += nul - from;
                if (fieldLen > limits.maxField || ++fields > limits.maxFields) throw new FilesError("tooManyEntries", "too many entries");
                fieldLen = 0;
                from = nul + 1;
              }
              if (fieldLen > limits.maxField) throw new FilesError("tooManyEntries", "field too long");
            }
            chunks.push(buf);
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
    if (code !== 0) throw await failure(proc, code);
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
          if (code !== 0) return fail(await failure(proc, code));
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
              stdin.write(buf, (err) => {
                if (!err) return resolve();
                // Schreibfehler (EPIPE): Der Prozess ist meist schon beendet; sein Exit-Code sagt, warum (z. B. 41).
                withTimeout(proc.exit, idleMs, null).then((code) =>
                  reject(code === 0 || code === null ? new FilesError("ioError", "file operation failed") : exitError(code)),
                );
              });
            }),
            gone,
          ]),
        );
      }
      stdin.end();
      const code = await guard(proc.exit);
      if (code !== 0) throw await failure(proc, code);
    } finally {
      writing = false;
    }
    return size;
  }

  interface PlanFile {
    dir: string; // Ordner relativ zur Wurzel, mit „/“ (leer = die Wurzel)
    base: string; // Dateiname
    size: number;
  }
  interface Plan {
    /** In ZIP-Reihenfolge; Dateien tragen ihren Pfad, damit tar sie in derselben Reihenfolge bekommt. */
    items: ({ name: string; mtime: number } & ({ dir: true } | { file: PlanFile }))[];
  }

  /**
   * Listet die Auswahl mit einem ssh-Aufruf und prüft die Grenzen, bevor etwas geliefert wird. Übersprungen wird, was die
   * Liste ausblendet (Teildateien, nicht ansprechbare Namen), und alles außer Dateien und Ordnern; Symlinks werden nie
   * verfolgt. Wie lokal zählen die Größen nur für diese Prüfung.
   */
  async function archivePlan(rels: string[][], limits: ArchiveLimits, onProc: (proc: SshProc) => void): Promise<Plan> {
    const unique = [...new Map(rels.map((r) => [joinRel(r), r])).values()];
    for (const rel of unique) {
      if (rel.length === 0) throw new FilesError("rootForbidden", "not allowed for the project folder itself");
      rel.forEach(parseName);
    }
    const proc = await start(ARCHIVE_LIST);
    onProc(proc);
    proc.stdin.on("error", () => {});
    proc.stdin.end(unique.map((r) => `${joinRel(r)}\n`).join(""));
    const items: Plan["items"] = [];
    const topNames = new Set<string>();
    let top = -1;
    let topName = "";
    let skipTop = false;
    const withChild = new Set<string>(); // Ordner mit mindestens einem übernommenen Eintrag darunter
    const dirs: { name: string; mtime: number }[] = [];
    let count = 0;
    let bytes = 0;

    /** Ein Fund (5 Felder). Die Grenzen werden sofort geprüft, damit ein riesiger Baum nicht erst ganz übertragen wird. */
    function consume(f: Buffer[]): void {
      const [flag, y, size, mtime] = f.slice(0, 4).map((b) => b.toString("latin1"));
      if (flag === "=") {
        top++;
        const rel = unique[top];
        if (!rel) throw new FilesError("ioError", "unexpected answer");
        topName = rel[rel.length - 1];
        skipTop = isPartName(topName);
        if (!skipTop) {
          // Im ZIP steht nur der letzte Teil: Gleiche Namen aus verschiedenen Ordnern lägen dort übereinander.
          if (topNames.has(topName)) throw new FilesError("exists", "target already exists");
          topNames.add(topName);
        }
        return;
      }
      if (top < 0 || skipTop) return;
      let sub: string;
      try {
        sub = utf8.decode(f[4]);
      } catch {
        return; // kein gültiges UTF-8: nicht ansprechbar
      }
      const parts = sub === "" ? [] : sub.split("/");
      if (parts.some((p) => isPartName(p) || !isAddressable(p))) return;
      const rel = [...unique[top]!, ...parts];
      const name = [topName, ...parts].join("/");
      const mtimeMs = Math.round(parseFloat(mtime) * 1000);
      if (y === "f") {
        // Rechte schon hier prüfen, sonst bräche das ZIP erst mitten im Strom ab.
        if (flag !== "r") throw new FilesError("ioError", "file is not readable");
        count++;
        bytes += Number(size);
        items.push({ name, mtime: mtimeMs, file: { dir: joinRel(rel.slice(0, -1)), base: rel[rel.length - 1], size: Number(size) } });
        if (parts.length > 0) withChild.add([topName, ...parts.slice(0, -1)].join("/"));
      } else if (y === "d") {
        dirs.push({ name, mtime: mtimeMs });
        if (parts.length > 0) withChild.add([topName, ...parts.slice(0, -1)].join("/"));
      }
      if (count > limits.maxFiles || bytes > limits.maxBytes || items.length + dirs.length > ZIP_MAX_ENTRIES) {
        throw new FilesError("tooLarge", "selection is too large");
      }
    }

    // Wartet je Stück höchstens `idleMs` (Leerlauf, nicht Gesamtdauer), insgesamt höchstens `listMaxMs`, und bricht beim
    // Überschreiten einer Grenze sofort ab (der Prozess wird dann beendet). Gezählt wird alles, was ankommt.
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, deps.listMaxMs ?? 10 * 60_000);
    try {
      const chunks = proc.stdout[Symbol.asyncIterator]();
      let buf: Buffer = Buffer.alloc(0);
      let fields: Buffer[] = [];
      let received = 0;
      let records = 0;
      const tooBig = () => new FilesError("tooLarge", "selection is too large");
      for (;;) {
        const r = await guard(chunks.next());
        if (r.done) break;
        const chunk = r.value as Buffer;
        received += chunk.length;
        if (received > MAX_LIST_BYTES) throw tooBig();
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        let from = 0;
        for (let end = buf.indexOf(0, from); end >= 0; end = buf.indexOf(0, from)) {
          if (end - from > MAX_LIST_FIELD) throw tooBig();
          fields.push(buf.subarray(from, end));
          from = end + 1;
          if (fields.length === 5) {
            if (++records > MAX_LIST_RECORDS) throw tooBig();
            consume(fields);
            fields = [];
          }
        }
        buf = buf.subarray(from);
        if (buf.length > MAX_LIST_FIELD) throw tooBig(); // ein Feld ohne Ende: nie weiter sammeln
      }
      if (buf.length > 0 || fields.length > 0) throw new FilesError("ioError", "unexpected answer");
      const code = await guard(proc.exit);
      if (code !== 0) throw timedOut ? exitError(null) : await failure(proc, code);
    } catch (err) {
      proc.kill();
      throw err instanceof FilesError ? err : new FilesError("ioError", "file operation failed");
    } finally {
      clearTimeout(deadline);
    }
    if (top + 1 !== unique.length) throw new FilesError("ioError", "unexpected answer");

    // Ein Ordner erscheint nur, wenn nichts darunter übernommen wurde (dann als leerer Ordner).
    for (const d of dirs) if (!withChild.has(d.name)) items.push({ name: d.name, mtime: d.mtime, dir: true });
    if (items.length > ZIP_MAX_ENTRIES) throw new FilesError("tooLarge", "selection is too large");
    return { items: items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
  }

  /**
   * Liefert die Einträge des Plans. Für die Dateien startet beim ersten Öffnen ein tar-Lauf (siehe ARCHIVE_TAR); jede Datei
   * nimmt den nächsten Eintrag aus dem Strom. Fail closed: Fehlt der Eintrag (gelöscht, tar endet früh), stimmt die Größe
   * nicht mehr mit der Liste überein, ist es keine Datei mehr (durch Link, Ordner, FIFO ersetzt) oder endet tar mit Exit ≠ 0
   * (gekürzt, gewachsen, nicht lesbar, Ordner nicht mehr unter der Wurzel), bricht das ZIP ab; das Verzeichnis am Ende wird
   * dann nie geschrieben. Anders als lokal, wo Gelöschtes entfällt und Gekürztes mit den gelesenen Bytes ins ZIP kommt:
   * Ein Download lässt sich wiederholen, ein stiller Datenfehler nicht. `onProc` meldet den Prozess, damit der Aufrufer ihn
   * beim Schließen des Stroms sofort beenden kann.
   */
  async function* archiveItems(plan: Plan, onProc: (proc: SshProc) => void): AsyncGenerator<ZipItem> {
    const wanted = plan.items.filter((i): i is typeof i & { file: PlanFile } => "file" in i);
    let proc: SshProc | undefined;
    let entries: AsyncGenerator<TarEntry> | undefined;
    const changed = () => new FilesError("ioError", "a file changed while packing");

    async function nextEntry(): Promise<TarEntry> {
      if (!proc) {
        proc = await start(ARCHIVE_TAR, String(deps.openTimeoutSec ?? 5));
        onProc(proc);
        proc.stdin.on("error", () => {});
        const { text, counts } = tarRuns(wanted.map((w) => w.file));
        proc.stdin.end(text);
        entries = readTarEntries(proc.stdout, counts);
      }
      let r: IteratorResult<TarEntry>;
      try {
        r = await guard(entries!.next());
      } catch (err) {
        // Das Skript bricht mit eigenem Code ab (z. B. 41: Ordner nicht mehr unter der Wurzel); der Strom endet dann nur früh.
        const code = await withTimeout(proc.exit, 1000, null);
        throw code !== null && code !== 0 ? await failure(proc, code) : err;
      }
      if (r.done) {
        const code = await withTimeout(proc.exit, 1000, null);
        throw code !== null && code !== 0 ? await failure(proc, code) : changed();
      }
      return r.value;
    }

    try {
      for (const item of plan.items) {
        if ("dir" in item) {
          yield { name: item.name, mtime: item.mtime, dir: true };
          continue;
        }
        const { size, base } = item.file;
        yield {
          name: item.name,
          mtime: item.mtime,
          open: async () => {
            const entry = await translated(nextEntry);
            if (!entry.isFile || entry.size !== size || entry.name !== `./${base}`) throw changed();
            return { size, stream: entry.body };
          },
        };
      }
      if (proc) {
        // Rest des Stroms lesen (Endblöcke), dann zählt der Exit-Code von tar.
        await translated(async () => {
          const r = await guard(entries!.next());
          if (!r.done) throw changed();
          const code = await guard(proc!.exit);
          if (code !== 0) throw await failure(proc!, code);
        });
      }
    } finally {
      proc?.kill();
    }
  }

  /**
   * Teilt die Dateien (in ZIP-Reihenfolge) in tar-Läufe: ein neuer Ordner (auch ein schon gesehener, wenn dazwischen ein
   * anderer kam) öffnet eine neue Kennung; ein Lauf hat höchstens 6 Ordner (Kennungen 4 bis 9, mehr kennt dash nicht) und 500 Namen. Liefert die Zeilen für stdin und
   * die Zahl der Einträge je Lauf, damit der Leser jedes Archiv genau an seinem Ende erwartet.
   */
  function tarRuns(list: PlanFile[]): { text: string; counts: number[] } {
    let text = "";
    const counts: number[] = [];
    let dirs = 0;
    let names = 0;
    let last: string | undefined;
    for (const file of list) {
      const newDir = file.dir !== last;
      if (counts.length > 0 && (names >= 500 || (newDir && dirs >= 6))) {
        text += "T\n";
        counts.push(0);
        dirs = 0;
        names = 0;
        last = undefined;
      }
      if (counts.length === 0) counts.push(0);
      if (file.dir !== last) {
        text += `D ${file.dir}\n`;
        dirs++;
        last = file.dir;
      }
      text += `F ${file.base}\n`;
      names++;
      counts[counts.length - 1]!++;
    }
    return { text, counts };
  }

  const files: SessionFiles = {
    list: (rel) =>
      translated(async () => {
        rel.forEach(parseName);
        const out = await collect(await start(LIST, joinRel(rel)), { maxBytes: MAX_DIR_LIST_BYTES, maxFields: MAX_DIR_FIELDS, maxField: MAX_LIST_FIELD });
        const f: Buffer[] = [];
        for (let from = 0; from < out.length; ) {
          const end = out.indexOf(0, from);
          if (end < 0) throw new FilesError("ioError", "unexpected answer");
          f.push(out.subarray(from, end));
          from = end + 1;
          if (f.length % PARSE_SLICE === 0) await new Promise<void>((r) => setImmediate(r));
        }
        if (f.length % 4 !== 0) throw new FilesError("ioError", "unexpected answer");
        const names: string[] = [];
        const entries: FileEntry[] = [];
        for (let i = 0; i < f.length; i += 4) {
          let name: string;
          try {
            name = utf8.decode(f[i + 3]);
          } catch {
            // Kein gültiges UTF-8: Der Name ließe sich nicht ansprechen. Lokal ist das ebenso „übersprungen“.
            names.push("\0");
            continue;
          }
          if (isPartName(name)) continue;
          names.push(name);
          if (isAddressable(name)) entries.push(entryOf(name, f.slice(i, i + 3).map(String)));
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
        const proc = await start(READ, parent, name, String(deps.openTimeoutSec ?? 5));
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
        let proc: SshProc | undefined;
        /** Räumt die Teildatei weg; der Name steht schon vor Schritt A fest, daher auch nach einem Zeitüberschreiten dort. */
        const cleanup = async () => {
          proc?.kill();
          // Erst warten, bis der Schreiber beendet ist, sonst könnte er die Teildatei nach dem Löschen neu anlegen.
          if (proc) await withTimeout(proc.exit, 5000, null).catch(() => {});
          await run(CLEAN, parent, tmpName).catch(() => {});
        };
        let a: RunResult;
        try {
          a = await runRaw(WRITE_A, parent, name, tmpName, flag);
        } catch (err) {
          await cleanup(); // die Teildatei kann schon angelegt sein, auch wenn die Antwort ausblieb
          throw err;
        }
        if (a.code !== 0) {
          // 255 und Zeitüberschreiten: unklar, ob die Datei entstand. Sonst hat das Skript vorher abgebrochen.
          if (a.code === 255 || a.code === null) await cleanup();
          throw exitError(a.code, a.stderr);
        }
        try {
          proc = await start(WRITE_B, parent, tmpName);
          const size = await pump(stream, proc, maxBytes);
          await run(WRITE_C, parent, name, tmpName, flag, String(size));
          return { size };
        } catch (err) {
          await cleanup();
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
        // Fehler im Ziel werden erst gemeldet, nachdem das Skript die Quelle geprüft hat (Reihenfolge wie lokal).
        let dst = { parent: "", name: "x" };
        let toError = 0;
        try {
          dst = locateNew(to);
        } catch (err) {
          if (!(err instanceof FilesError)) throw err;
          toError = err.code === "rootForbidden" ? 47 : 48;
        }
        const lexicallyInside = to.length > from.length && from.every((p, i) => p === to[i]);
        await run(RENAME, src.parent, src.name, dst.parent, dst.name, lexicallyInside ? "1" : "0", String(toError));
      }),

    remove: (rel) =>
      translated(async () => {
        const { parent, name } = locate(rel);
        await finishByActivity(await start(REMOVE, parent, name));
      }),

    removeMany: (rels, onRemoved) =>
      translated(async () => {
        rels.forEach(locate); // erst alles prüfen, dann löschen
        if (rels.length === 0) return;
        const proc = await start(REMOVE_MANY);
        proc.stdin.on("error", () => {});
        proc.stdin.end(rels.map((r) => `${joinRel(r)}\n`).join(""));
        let removed = 0;
        await finishByActivity(proc, (chunk) => {
          for (const b of chunk) if (b === 0 && removed < rels.length) onRemoved?.(rels[removed++]!);
        });
      }),

    // Der Durchlauf startet erst beim ersten Lesen; Fehler daraus (fehlt, zu groß, nicht lesbar) kommen als Fehler des
    // Stroms, aber vor dem ersten Byte. Danach bricht das ZIP nur ab, wenn sich Dateien ändern oder die Verbindung endet.
    archive(rels, limits = ARCHIVE_LIMITS) {
      // Der gerade laufende ssh-Prozess (erst die Liste, dann tar). Wird der Strom zerstört, wird er sofort beendet, und ein
      // Prozess, der erst danach startet, ebenfalls (kein verwaister ssh-Prozess, der einen der Plätze für Datenströme hält).
      let current: SshProc | undefined;
      let destroyed = false;
      const track = (proc: SshProc) => {
        current = proc;
        if (destroyed) proc.kill();
      };
      const zip = zipStream(
        (async function* () {
          const plan = await translated(() => archivePlan(rels, limits, track));
          if (destroyed) return;
          yield* archiveItems(plan, track);
        })(),
        limits.maxBytes,
      );
      // Readable.from wartet beim Zerstören auf den Generator, und der auf den Prozess: Hängt er, würde es bis zum Leerlauf
      // von ssh dauern. Darum den Prozess sofort beenden, dann endet auch das Warten.
      const destroy = zip._destroy.bind(zip);
      zip._destroy = (err, done) => {
        destroyed = true;
        current?.kill();
        destroy(err, done);
      };
      return zip;
    },
  };
  return files;
}
