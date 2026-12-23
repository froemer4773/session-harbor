import { call, errorText } from "./api";
import { describeError, type ErrorBody } from "./errors";
import { t } from "./i18n";
import { type FileEntry } from "./filesModel";

export type Failure = { ok: false; message: string };
export type ListResult = { ok: true; path: string; entries: FileEntry[]; skipped: number } | Failure;
export type DoneResult = { ok: true } | Failure;
export type UploadResult = { ok: true } | { ok: false; message: string; code?: string; status?: number };

const base = (id: number) => `/api/sessions/${id}/files`;

async function done(run: () => Promise<Response>): Promise<DoneResult> {
  try {
    const res = await run();
    return res.ok ? { ok: true } : { ok: false, message: await errorText(res) };
  } catch {
    return { ok: false, message: t("files.offline") };
  }
}

export async function listFiles(id: number, path: string): Promise<ListResult> {
  try {
    const res = await call("GET", `${base(id)}?path=${encodeURIComponent(path)}`);
    if (!res.ok) return { ok: false, message: await errorText(res) };
    const b = (await res.json()) as { path: string; entries: FileEntry[]; skipped?: number };
    return { ok: true, path: b.path, entries: b.entries, skipped: b.skipped ?? 0 };
  } catch {
    return { ok: false, message: t("files.offline") };
  }
}

export const makeFolder = (id: number, path: string) => done(() => call("POST", `${base(id)}/mkdir`, { path }));
export const renameEntry = (id: number, from: string, to: string) => done(() => call("POST", `${base(id)}/rename`, { from, to }));
/** Der Server hört beim ersten Fehler auf; danach die Liste neu laden. */
export const deleteEntries = (id: number, paths: string[]) => done(() => call("POST", `${base(id)}/delete`, { paths }));

export const UPLOAD_CONTENT_TYPE = "application/octet-stream";

/** Ohne ausdrücklichen Inhaltstyp sendet der Browser den der Datei, und der Server antwortet 415. */
export function applyUploadHeaders(xhr: { setRequestHeader(name: string, value: string): void }): void {
  xhr.setRequestHeader("Content-Type", UPLOAD_CONTENT_TYPE);
}

export type UploadOptions = { overwrite?: boolean; onProgress?: (fraction: number) => void; signal?: AbortSignal };

/** Lädt eine Datei in `dir` hoch (roher Körper per PUT). Den Origin setzt der Browser selbst. */
export function uploadFile(id: number, dir: string, file: File, opts: UploadOptions = {}): Promise<UploadResult> {
  return new Promise((resolve) => {
    const failed = (message: string): UploadResult => ({ ok: false, message });
    if (opts.signal?.aborted) return resolve(failed(t("err.unknown", { status: 0 })));
    const xhr = new XMLHttpRequest();
    const q = `path=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}${opts.overwrite ? "&overwrite=1" : ""}`;
    xhr.open("PUT", `${base(id)}/upload?${q}`);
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
