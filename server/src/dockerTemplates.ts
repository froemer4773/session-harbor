import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_TEMPLATES } from "./dockerDefaults.js";
import { SSH_USER_RE } from "./ssh.js";

// Docker-Vorlagen: Was die App auf Hosts als Container anlegen darf. Die Liste liegt als JSON in `settings`
// (Schlüssel `docker_templates`); fehlt sie oder ist sie ungültig, gelten die Standardvorlagen.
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

export const TEMPLATES_MAX = 20;
export const DOCKERFILE_MAX = 20_000;
export const EXTRA_OPTIONS_MAX = 1000;
export const PORTS_MAX = 10;
export const ENV_MAX = 30;
export const TITLE_MAX = 40;
const LABEL_MAX = 40;
const ENV_VALUE_MAX = 1000;
const IMAGE_MAX = 200;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CONTROL = /[\x00-\x1f\x7f]/;

/** Name eines Images aus einer Registry: kein führendes `-` (sonst läse Docker eine Option), kein Leerraum, keine Steuerzeichen. */
export const isImageName = (s: string) => s !== "" && s.length <= IMAGE_MAX && !s.startsWith("-") && !/[\s\x00-\x1f\x7f]/.test(s);

type Err = { error: string; params?: Record<string, string | number> };
const bad = (error: string, params?: Err["params"]): Err => ({ error, ...(params ? { params } : {}) });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function cleanOne(raw: unknown, n: number): DockerTemplate | Err {
  const at = { n };
  if (!isObj(raw)) return bad("docker.template.invalid", at);
  const { id, title, containerName, source, ports, env, restart, extraOptions } = raw;
  if (typeof id !== "string" || !ID_RE.test(id)) return bad("docker.template.id", at);
  if (typeof title !== "string" || title.trim() === "" || title.length > TITLE_MAX || CONTROL.test(title)) {
    return bad("docker.template.title", { ...at, max: TITLE_MAX });
  }
  if (typeof containerName !== "string" || !CONTAINER_RE.test(containerName)) {
    return bad("docker.template.containerName", at);
  }

  let src: DockerSource;
  if (!isObj(source)) return bad("docker.template.source", at);
  if (source.kind === "image") {
    const image = source.image;
    if (typeof image !== "string" || !isImageName(image)) {
      return bad("docker.template.image", at);
    }
    src = { kind: "image", image };
  } else if (source.kind === "dockerfile") {
    const df = source.dockerfile;
    if (typeof df !== "string" || df.length > DOCKERFILE_MAX || df.includes("\0") || !/^\s*FROM\s/im.test(df)) {
      return bad("docker.template.dockerfile", { ...at, max: DOCKERFILE_MAX });
    }
    src = { kind: "dockerfile", dockerfile: df };
  } else return bad("docker.template.source", at);

  if (!Array.isArray(ports) || ports.length > PORTS_MAX) return bad("docker.template.ports", { ...at, max: PORTS_MAX });
  const cleanPorts: DockerPort[] = [];
  for (const p of ports) {
    if (!isObj(p)) return bad("docker.template.ports", { ...at, max: PORTS_MAX });
    const { containerPort, label, bind } = p;
    if (!Number.isInteger(containerPort) || (containerPort as number) < 1 || (containerPort as number) > 65535) {
      return bad("docker.template.port", at);
    }
    if (typeof label !== "string" || label.length > LABEL_MAX || CONTROL.test(label)) return bad("docker.template.portLabel", at);
    if (bind !== "all" && bind !== "local") return bad("docker.template.portBind", at);
    cleanPorts.push({ containerPort: containerPort as number, label, bind });
  }

  if (!Array.isArray(env) || env.length > ENV_MAX) return bad("docker.template.env", { ...at, max: ENV_MAX });
  const cleanEnv: { name: string; value: string }[] = [];
  for (const e of env) {
    if (!isObj(e) || typeof e.name !== "string" || !ENV_NAME_RE.test(e.name) || e.name.length > 100) {
      return bad("docker.template.envName", at);
    }
    if (typeof e.value !== "string" || e.value.length > ENV_VALUE_MAX || /[\x00\r\n]/.test(e.value)) {
      return bad("docker.template.envValue", at);
    }
    cleanEnv.push({ name: e.name, value: e.value });
  }

  if (restart !== "no" && restart !== "unless-stopped") return bad("docker.template.restart", at);
  if (typeof extraOptions !== "string" || extraOptions.length > EXTRA_OPTIONS_MAX || /[\x00\r\n]/.test(extraOptions)) {
    return bad("docker.template.extraOptions", { ...at, max: EXTRA_OPTIONS_MAX });
  }

  const out: DockerTemplate = {
    id,
    title: title.trim(),
    containerName,
    source: src,
    ports: cleanPorts,
    env: cleanEnv,
    restart,
    extraOptions,
  };
  for (const key of ["sshKeyUser", "passwordUser"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "string" || !SSH_USER_RE.test(v)) return bad("docker.template.user", at);
    out[key] = v;
  }
  if (raw.sshPortIndex !== undefined) {
    const i = raw.sshPortIndex;
    if (!Number.isInteger(i) || (i as number) < 0 || (i as number) >= cleanPorts.length) return bad("docker.template.sshPortIndex", at);
    out.sshPortIndex = i as number;
  }
  return out;
}

/** Prüft die ganze Liste. Gibt die bereinigte Liste oder einen Fehler mit Code und Parametern zurück. */
export function cleanTemplates(input: unknown): DockerTemplate[] | Err {
  if (!Array.isArray(input)) return bad("docker.templates.invalid");
  if (input.length > TEMPLATES_MAX) return bad("docker.templates.tooMany", { max: TEMPLATES_MAX });
  const list: DockerTemplate[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < input.length; i++) {
    const t = cleanOne(input[i], i + 1);
    if ("error" in t) return t;
    if (ids.has(t.id)) return bad("docker.template.idDuplicate", { n: i + 1, id: t.id });
    ids.add(t.id);
    list.push(t);
  }
  return list;
}

const KEY = "docker_templates";

/** Die eigene Liste; undefined, wenn keine (oder keine gültige) gespeichert ist. */
function storedTemplates(db: DatabaseSync): DockerTemplate[] | undefined {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as { value: string } | undefined;
  if (row) {
    try {
      const r = cleanTemplates(JSON.parse(row.value));
      if (Array.isArray(r)) return r;
    } catch {
      /* ungültig: Standard */
    }
  }
  return undefined;
}

export function loadTemplates(db: DatabaseSync): DockerTemplate[] {
  return storedTemplates(db) ?? structuredClone(DEFAULT_TEMPLATES);
}

/** Falsch, solange die Standardvorlagen gelten. */
export function hasStoredTemplates(db: DatabaseSync): boolean {
  return storedTemplates(db) !== undefined;
}

export function saveTemplates(db: DatabaseSync, list: DockerTemplate[]): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    KEY,
    JSON.stringify(list),
  );
}

export function resetTemplates(db: DatabaseSync): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(KEY);
}
