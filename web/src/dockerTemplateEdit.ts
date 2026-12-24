// Reine Funktionen für den Entwurf einer Docker-Vorlage (ohne DOM, damit testbar). Die Grenzen und Muster spiegeln
// `server/src/dockerTemplates.ts`; der Server prüft alles noch einmal, hier geht es nur um schnelle, verständliche Hinweise.
import type { DockerTemplate } from "./dockerApi";

export const TEMPLATES_MAX = 20;
export const PORTS_MAX = 10;
export const ENV_MAX = 30;
export const TITLE_MAX = 40;
export const LABEL_MAX = 40;
export const ENV_VALUE_MAX = 1000;
export const IMAGE_MAX = 200;
export const DOCKERFILE_MAX = 20_000;
export const EXTRA_OPTIONS_MAX = 1000;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Wie `SSH_USER_RE` in server/src/ssh.ts.
const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const CONTROL = /[\x00-\x1f\x7f]/;

export interface PortDraft {
  containerPort: string;
  label: string;
  bind: "all" | "local";
}

export interface TemplateDraft {
  id: string;
  title: string;
  containerName: string;
  kind: "image" | "dockerfile";
  image: string;
  dockerfile: string;
  ports: PortDraft[];
  env: { name: string; value: string }[];
  restart: "no" | "unless-stopped";
  extraOptions: string;
  sshKeyUser: string;
  passwordUser: string;
  /** Index in `ports` als Text; leer = kein SSH-Port. */
  sshPortIndex: string;
}

/** Schlüssel der Fehlertexte (`docker.err.*` in den Wörterbüchern). */
export type DraftError =
  | "docker.err.titleEmpty"
  | "docker.err.titleTooLong"
  | "docker.err.titleInvalid"
  | "docker.err.idInvalid"
  | "docker.err.idDuplicate"
  | "docker.err.containerNameInvalid"
  | "docker.err.imageEmpty"
  | "docker.err.imageInvalid"
  | "docker.err.dockerfileNoFrom"
  | "docker.err.dockerfileTooLong"
  | "docker.err.tooManyPorts"
  | "docker.err.portInvalid"
  | "docker.err.portLabelTooLong"
  | "docker.err.tooManyEnv"
  | "docker.err.envNameInvalid"
  | "docker.err.envValueInvalid"
  | "docker.err.extraOptionsTooLong"
  | "docker.err.extraOptionsInvalid"
  | "docker.err.userInvalid"
  | "docker.err.sshPortIndexInvalid";

export function emptyTemplate(): TemplateDraft {
  return {
    id: "",
    title: "",
    containerName: "",
    kind: "image",
    image: "",
    dockerfile: "",
    ports: [],
    env: [],
    restart: "unless-stopped",
    extraOptions: "",
    sshKeyUser: "",
    passwordUser: "",
    sshPortIndex: "",
  };
}

export function fromTemplate(t: DockerTemplate): TemplateDraft {
  return {
    id: t.id,
    title: t.title,
    containerName: t.containerName,
    kind: t.source.kind,
    image: t.source.kind === "image" ? t.source.image : "",
    dockerfile: t.source.kind === "dockerfile" ? t.source.dockerfile : "",
    ports: t.ports.map((p) => ({ containerPort: String(p.containerPort), label: p.label, bind: p.bind })),
    env: t.env.map((e) => ({ ...e })),
    restart: t.restart,
    extraOptions: t.extraOptions,
    sshKeyUser: t.sshKeyUser ?? "",
    passwordUser: t.passwordUser ?? "",
    sshPortIndex: t.sshPortIndex === undefined ? "" : String(t.sshPortIndex),
  };
}

/** Kleinbuchstaben, Ziffern und `-`, höchstens 32 Zeichen: Vorschlag für die id aus dem Titel. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
}

/** Entfernt den Port `i` und hält den Verweis auf den SSH-Port richtig (der entfernte Port selbst: kein SSH-Port mehr). */
export function removePort(d: TemplateDraft, i: number): TemplateDraft {
  const ports = d.ports.filter((_, k) => k !== i);
  let ssh = d.sshPortIndex;
  if (ssh !== "") {
    const s = Number(ssh);
    if (s === i) ssh = "";
    else if (s > i) ssh = String(s - 1);
  }
  return { ...d, ports, sshPortIndex: ssh };
}

const isImageName = (s: string) => !s.startsWith("-") && !/[\s\x00-\x1f\x7f]/.test(s);

/**
 * Erster Fehler des Entwurfs (Schlüssel für `t()`), sonst undefined. `all` ist die ganze Liste inklusive `d`; eine andere
 * Vorlage mit gleicher id ist ein Fehler.
 */
export function validateDraft(d: TemplateDraft, all: TemplateDraft[] = []): DraftError | undefined {
  if (d.title.trim() === "") return "docker.err.titleEmpty";
  if (CONTROL.test(d.title)) return "docker.err.titleInvalid";
  if (d.title.length > TITLE_MAX) return "docker.err.titleTooLong";
  if (!ID_RE.test(d.id)) return "docker.err.idInvalid";
  if (all.some((x) => x !== d && x.id === d.id)) return "docker.err.idDuplicate";
  if (!CONTAINER_RE.test(d.containerName)) return "docker.err.containerNameInvalid";

  if (d.kind === "image") {
    const image = d.image.trim();
    if (image === "") return "docker.err.imageEmpty";
    if (image.length > IMAGE_MAX || !isImageName(image)) return "docker.err.imageInvalid";
  } else {
    if (d.dockerfile.length > DOCKERFILE_MAX) return "docker.err.dockerfileTooLong";
    if (d.dockerfile.includes("\0") || !/^\s*FROM\s/im.test(d.dockerfile)) return "docker.err.dockerfileNoFrom";
  }

  if (d.ports.length > PORTS_MAX) return "docker.err.tooManyPorts";
  for (const p of d.ports) {
    if (!/^\d{1,5}$/.test(p.containerPort) || Number(p.containerPort) < 1 || Number(p.containerPort) > 65535) return "docker.err.portInvalid";
    if (p.label.length > LABEL_MAX || CONTROL.test(p.label)) return "docker.err.portLabelTooLong";
  }

  if (d.env.length > ENV_MAX) return "docker.err.tooManyEnv";
  for (const e of d.env) {
    if (!ENV_NAME_RE.test(e.name) || e.name.length > 100) return "docker.err.envNameInvalid";
    if (e.value.length > ENV_VALUE_MAX || /[\x00\r\n]/.test(e.value)) return "docker.err.envValueInvalid";
  }

  if (d.extraOptions.length > EXTRA_OPTIONS_MAX) return "docker.err.extraOptionsTooLong";
  if (/[\x00\r\n]/.test(d.extraOptions)) return "docker.err.extraOptionsInvalid";

  for (const u of [d.sshKeyUser, d.passwordUser]) {
    if (u !== "" && !USER_RE.test(u)) return "docker.err.userInvalid";
  }
  if (d.sshPortIndex !== "") {
    const i = Number(d.sshPortIndex);
    if (!/^\d+$/.test(d.sshPortIndex) || i >= d.ports.length) return "docker.err.sshPortIndexInvalid";
  }
  return undefined;
}

/** Erster Fehler der Liste (Anzahl und jede Vorlage), sonst undefined. */
export function validateList(list: TemplateDraft[]): DraftError | undefined {
  for (const d of list) {
    const e = validateDraft(d, list);
    if (e) return e;
  }
  return undefined;
}

/** Die Liste, wie der Server sie erwartet: Zahlen als Zahlen, leere optionale Felder fehlen. */
export function toPayload(list: TemplateDraft[]): DockerTemplate[] {
  return list.map((d) => {
    const out: DockerTemplate = {
      id: d.id,
      title: d.title.trim(),
      containerName: d.containerName,
      source: d.kind === "image" ? { kind: "image", image: d.image.trim() } : { kind: "dockerfile", dockerfile: d.dockerfile },
      ports: d.ports.map((p) => ({ containerPort: Number(p.containerPort), label: p.label, bind: p.bind })),
      env: d.env.map((e) => ({ name: e.name, value: e.value })),
      restart: d.restart,
      extraOptions: d.extraOptions,
    };
    if (d.sshKeyUser !== "") out.sshKeyUser = d.sshKeyUser;
    if (d.passwordUser !== "") out.passwordUser = d.passwordUser;
    if (d.sshPortIndex !== "") out.sshPortIndex = Number(d.sshPortIndex);
    return out;
  });
}
