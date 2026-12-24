import { call } from "./api";
import { withPasswordReauth, withReauth } from "./authConfig";
import { readError } from "./errors";

// Aufrufe der Docker-Schnittstellen. Typen wie die Antworten des Servers (server/src/docker.ts, dockerTemplates.ts,
// dockerDriver.ts, dockerJobs.ts). Ergebnis wie bei der Palette: `{ok:true,…} | {ok:false,message}`.

export type DockerSource = { kind: "image"; image: string } | { kind: "dockerfile"; dockerfile: string };

export interface DockerPort {
  containerPort: number;
  label: string;
  bind: "all" | "local";
}

export interface DockerTemplate {
  id: string;
  title: string;
  containerName: string;
  source: DockerSource;
  ports: DockerPort[];
  env: { name: string; value: string }[];
  restart: "no" | "unless-stopped";
  extraOptions: string;
  sshKeyUser?: string;
  passwordUser?: string;
  sshPortIndex?: number;
}

export interface TemplatesView {
  templates: DockerTemplate[];
  /** Wahr, solange die Standardvorlagen gelten (nichts Eigenes gespeichert). */
  defaults: boolean;
}

export interface DockerContainer {
  /** Volle ID. */
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: { container: number; host?: number; proto: string; bind?: string }[];
  /** Von SessionHarbor angelegt (Marker von Docker bestätigt); nur diese lassen sich verwalten. */
  managed: boolean;
  templateId?: string;
}

export interface DeployPreview {
  command: string;
  dangerous: boolean;
  exposed: boolean;
}

export type JobState = "building" | "starting" | "configuring" | "done" | "error";

export interface JobView {
  state: JobState;
  lines: string[];
  /** Fehlercode (`docker.*`) bei state `error`; Text über `err.<code>`. */
  code?: string;
  container?: { id: string; name: string; ports: { container: number; host: number }[] };
  /** Nur beim ersten Abruf eines fertigen Auftrags. */
  secret?: { user: string; password: string };
}

export type ApiFail = { ok: false; message: string; code?: string; /** Person hat die Bestätigung abgebrochen (Meldung ist schon gesetzt). */ cancelled?: boolean };
export type ApiResult<T> = ({ ok: true } & T) | ApiFail;

/** Für Aktionen mit Bestätigung: Abmeldung und Meldung bei abgebrochener Passkey-Bestätigung. */
export interface ReauthHooks {
  onUnauthorized: () => void;
  setMsg: (m: string) => void;
  /** Mit Passwort-Anmeldung: fragt nach dem Passwort (undefined = abgebrochen). Ohne: Bestätigung per Passkey. */
  askPassword?: () => Promise<string | undefined>;
}

const host = (hostId: string) => `/api/hosts/${encodeURIComponent(hostId)}/docker`;

async function finish<T extends object>(res: Response, pick: (body: unknown) => T): Promise<ApiResult<T>> {
  if (!res.ok) {
    const e = await readError(res);
    return { ok: false, message: e.text, ...(e.code ? { code: e.code } : {}) };
  }
  return { ok: true, ...pick(await res.json()) };
}

async function run<T extends object>(failed: string, send: () => Promise<Response>, pick: (body: unknown) => T, hooks?: ReauthHooks): Promise<ApiResult<T>> {
  try {
    const res = !hooks
      ? await send()
      : hooks.askPassword
        ? await withPasswordReauth(send, hooks.askPassword, hooks.onUnauthorized, hooks.setMsg)
        : await withReauth(send, hooks.onUnauthorized, hooks.setMsg);
    if (!res) return { ok: false, message: "", cancelled: true };
    if (res.status === 401) {
      hooks?.onUnauthorized();
      return { ok: false, message: "", cancelled: true };
    }
    return await finish(res, pick);
  } catch {
    return { ok: false, message: failed };
  }
}

// --- Vorlagen (Einstellungen) ---

const asTemplates = (b: unknown) => b as TemplatesView;

export const loadTemplates = (failed: string) => run(failed, () => call("GET", "/api/docker/templates"), asTemplates);

export const saveTemplates = (list: DockerTemplate[], failed: string, hooks: ReauthHooks) =>
  run(failed, () => call("PUT", "/api/docker/templates", { templates: list }), asTemplates, hooks);

export const resetTemplates = (failed: string, hooks: ReauthHooks) => run(failed, () => call("DELETE", "/api/docker/templates"), asTemplates, hooks);

// --- Container je Host (Reiter „Docker“) ---

export const listContainers = (hostId: string, failed: string) =>
  run(failed, () => call("GET", `${host(hostId)}/containers`), (b) => b as { containers: DockerContainer[] });

export const previewDeploy = (hostId: string, templateId: string, failed: string) =>
  run(failed, () => call("GET", `${host(hostId)}/preview?templateId=${encodeURIComponent(templateId)}`), (b) => b as DeployPreview);

/** Startet den Auftrag (202, `jobId`); verlangt eine frische Bestätigung. */
export const deploy = (hostId: string, templateId: string, failed: string, hooks: ReauthHooks) =>
  run(failed, () => call("POST", `${host(hostId)}/deploy`, { templateId }), (b) => b as { jobId: string }, hooks);

/** Stand eines Auftrags. Das Einmal-Passwort kommt nur beim ersten Abruf des fertigen Auftrags. */
export const jobStatus = (hostId: string, jobId: string, failed: string) =>
  run(failed, () => call("GET", `${host(hostId)}/jobs/${encodeURIComponent(jobId)}`), (b) => ({ job: b as JobView }));

export const stopContainer = (hostId: string, containerId: string, failed: string) =>
  run(failed, () => call("POST", `${host(hostId)}/containers/${encodeURIComponent(containerId)}/stop`, {}), () => ({}));

export const restartContainer = (hostId: string, containerId: string, failed: string) =>
  run(failed, () => call("POST", `${host(hostId)}/containers/${encodeURIComponent(containerId)}/restart`, {}), () => ({}));

/** Entfernt den Container, mit `withImage` auch das von der App gebaute Image. `imageKept`: das Image ist geblieben. */
export const removeContainer = (hostId: string, containerId: string, withImage: boolean, failed: string, hooks: ReauthHooks) =>
  run(
    failed,
    () => call("DELETE", `${host(hostId)}/containers/${encodeURIComponent(containerId)}?image=${withImage ? "1" : "0"}`),
    (b) => b as { imageKept: boolean },
    hooks,
  );
