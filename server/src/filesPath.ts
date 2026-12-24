// Pfad- und Namensregeln des Datei-Explorers. Reine Funktionen ohne Dateizugriff;
// alle Ebenen (lokal, per SSH, HTTP) prüfen Pfade zuerst hier.

export type FilesErrorCode =
  | "notFound"
  | "exists"
  | "outsideRoot"
  | "invalidName"
  | "tooLarge"
  | "tooManyEntries"
  | "notADirectory"
  | "isDirectory"
  | "intoItself"
  | "rootForbidden"
  | "ioError"
  | "hostUnreachable";

export class FilesError extends Error {
  constructor(
    readonly code: FilesErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FilesError";
  }
}

const PART_MAX = 255; // Bytes (UTF-8), wie die Grenze des Dateisystems
const PATH_MAX = 4096;

// Verboten: Steuerzeichen (< 0x20, inkl. NUL, \n, \t), 0x7f und der Rückwärts-Schrägstrich.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\]/;

function checkPart(part: string): void {
  if (part.length < 1 || Buffer.byteLength(part, "utf8") > PART_MAX) {
    throw new FilesError("invalidName", "Name muss 1 bis 255 Bytes lang sein");
  }
  if (part === "." || part === "..") {
    throw new FilesError("invalidName", "Name nicht erlaubt");
  }
  if (FORBIDDEN_CHARS.test(part)) {
    throw new FilesError("invalidName", "Name enthält unzulässige Zeichen");
  }
}

/** Zerlegt einen relativen Pfad in Teile; `[]` (Wurzel) nur mit `allowRoot`. */
export function parseRel(raw: unknown, opts: { allowRoot?: boolean } = {}): string[] {
  if (typeof raw !== "string") {
    throw new FilesError("invalidName", "Pfad muss ein Text sein");
  }
  if (raw === "") {
    if (opts.allowRoot) return [];
    throw new FilesError("rootForbidden", "Die Wurzel ist hier nicht erlaubt");
  }
  if (raw.length > PATH_MAX) {
    throw new FilesError("invalidName", "Pfad zu lang");
  }
  const parts = raw.split("/");
  for (const part of parts) checkPart(part); // leere Teile (führendes "/", "//") fallen hier durch
  return parts;
}

/** Ein einzelner Dateiname ohne Schrägstrich. */
export function parseName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new FilesError("invalidName", "Name muss ein Text sein");
  }
  if (raw.includes("/")) {
    throw new FilesError("invalidName", "Name darf keinen Schrägstrich enthalten");
  }
  checkPart(raw);
  return raw;
}

/** Erkennt unfertige Upload-Dateien der Form `.NAME.part-XXXX` (mindestens 4 Zeichen nach `part-`). */
export function isPartName(name: string): boolean {
  return /^\..+\.part-.{4,}$/s.test(name);
}

export function joinRel(parts: string[]): string {
  return parts.join("/");
}

/** Höchstens so lange darf eine Übertragung ohne ein Byte stillstehen, am Socket des Servers wie gegenüber einem Fremdhost (ssh). */
export const FILES_IDLE_MS = 60_000;
