import { call } from "./api";
import { describeError, readError, type ErrorBody } from "./errors";
import { t } from "./i18n";
import { type FileEntry } from "./filesModel";

export type Failure = { ok: false; message: string };
export type ListResult = { ok: true; path: string; entries: FileEntry[]; skipped: number } | Failure;
export type DoneResult = { ok: true } | Failure;
export type UploadResult = { ok: true } | { ok: false; message: string; code?: string; status?: number };

let reauthListener: (() => void) | null = null;
/** Meldet, wenn der Server die Bestätigung der Shell neu verlangt (nur bei Host-Dateien). */
export function onReauthNeeded(listener: (() => void) | null): void {
  reauthListener = listener;
}
function checkReauth(code: string | undefined): void {
  if (code === "common.reauth") reauthListener?.();
}
async function errorText(res: Response): Promise<string> {
  const { code, text } = await readError(res);
  checkReauth(code);
  return text;
}

/** Home-Ordner des Hosts relativ zu `/`; null, wenn er sich nicht ermitteln lässt. */
export async function homeFolder(base: string): Promise<string | null> {
  try {
    const res = await call("GET", `${base}/home`);
    if (res.ok) return ((await res.json()) as { path: string }).path;
    await errorText(res);
  } catch {
    // Die Liste meldet denselben Ausfall.
  }
  return null;
}

async function done(run: () => Promise<Response>): Promise<DoneResult> {
  try {
    const res = await run();
    return res.ok ? { ok: true } : { ok: false, message: await errorText(res) };
  } catch {
    return { ok: false, message: t("files.offline") };
  }
}

export async function listFiles(base: string, path: string): Promise<ListResult> {
  try {
    const res = await call("GET", `${base}?path=${encodeURIComponent(path)}`);
    if (!res.ok) return { ok: false, message: await errorText(res) };
    const b = (await res.json()) as { path: string; entries: FileEntry[]; skipped?: number };
    return { ok: true, path: b.path, entries: b.entries, skipped: b.skipped ?? 0 };
  } catch {
    return { ok: false, message: t("files.offline") };
  }
}

export const makeFolder = (base: string, path: string) => done(() => call("POST", `${base}/mkdir`, { path }));
export const renameEntry = (base: string, from: string, to: string) => done(() => call("POST", `${base}/rename`, { from, to }));
/** Der Server hört beim ersten Fehler auf; danach die Liste neu laden. */
export const deleteEntries = (base: string, paths: string[]) => done(() => call("POST", `${base}/delete`, { paths }));

export const UPLOAD_CONTENT_TYPE = "application/octet-stream";

/** Ohne ausdrücklichen Inhaltstyp sendet der Browser den der Datei, und der Server antwortet 415. */
export function applyUploadHeaders(xhr: { setRequestHeader(name: string, value: string): void }): void {
  xhr.setRequestHeader("Content-Type", UPLOAD_CONTENT_TYPE);
}

export type UploadOptions = { overwrite?: boolean; onProgress?: (fraction: number) => void; signal?: AbortSignal };

/** Lädt eine Datei in `dir` hoch (roher Körper per PUT). Den Origin setzt der Browser selbst. */
export function uploadFile(base: string, dir: string, file: File, opts: UploadOptions = {}): Promise<UploadResult> {
  return new Promise((resolve) => {
    const failed = (message: string): UploadResult => ({ ok: false, message });
    if (opts.signal?.aborted) return resolve(failed(t("err.unknown", { status: 0 })));
    const xhr = new XMLHttpRequest();
    const q = `path=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}${opts.overwrite ? "&overwrite=1" : ""}`;
    xhr.open("PUT", `${base}/upload?${q}`);
    applyUploadHeaders(xhr);
    const onAbort = () => xhr.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (r: UploadResult) => {
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(r);
    };
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return finish({ ok: true });
      let body: ErrorBody | undefined;
      try {
        const parsed: unknown = JSON.parse(xhr.responseText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as ErrorBody;
      } catch {
        // Kein JSON (Proxy-Fehlerseite): nur der Status zählt.
      }
      const info = describeError(xhr.status, body);
      checkReauth(info.code);
      finish({ ok: false, message: info.text, code: info.code, status: xhr.status });
    };
    xhr.onerror = () => finish(failed(t("err.unknown", { status: 0 })));
    xhr.onabort = () => finish(failed(t("err.unknown", { status: 0 })));
    xhr.send(file);
  });
}


function clickLink(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.append(a);
  a.click();
  a.remove();
}

/**
 * Startet einen Download. Der Browser zeigt bei einem normalen Download-Link keinen Grund, wenn der Server ablehnt
 * (zu groß, zu viele Übertragungen …). Darum fragt eine Probe zuerst; sie endet, sobald die Kopfzeilen da sind.
 */
export async function startDownload(
  url: string,
  onError: (message: string) => void,
  opts: { controller?: AbortController; fetch?: typeof fetch; begin?: (url: string) => void } = {},
): Promise<void> {
  const { controller = new AbortController(), begin = clickLink } = opts;
  const { signal } = controller;
  try {
    const res = await (opts.fetch ?? fetch)(url, { signal, credentials: "same-origin" });
    if (signal.aborted) return;
    if (!res.ok) return onError(await errorText(res));
    controller.abort();
    begin(url);
  } catch {
    if (!signal.aborted) onError(t("files.offline"));
  }
}
