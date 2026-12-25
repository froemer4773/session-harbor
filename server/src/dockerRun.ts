import { randomInt } from "node:crypto";
import { parseExtraOptions } from "./dockerOptions.js";
import type { DockerTemplate } from "./dockerTemplates.js";
import { shq } from "./ssh.js";

// Baut aus einer Vorlage die Argumente für `docker run` (ohne das Programm `docker`), die Vorschau für die
// Oberfläche und das Zufallspasswort. Reine Funktionen, kein Docker-Aufruf.
export const MANAGED_LABEL = "com.sessionharbor.managed";
export const TEMPLATE_LABEL = "com.sessionharbor.template";
/** Auftrag, der den Container angelegt hat; nur damit erkennt das Aufräumen nach einem gescheiterten `run` den eigenen Container. */
export const JOB_LABEL = "com.sessionharbor.job";

/** Image, das der Container startet: bei einem Dockerfile der lokal gebaute Tag, sonst das Image wie angegeben. */
export function imageTagOf(t: DockerTemplate): string {
  return t.source.kind === "dockerfile" ? `sessionharbor/${t.id}:latest` : t.source.image;
}

/** Argumente für `docker run`, beginnend mit `run`. Wirft bei ungültigen Extra-Optionen (Aufrufer prüfen vorher). */
export function buildRunArgs(t: DockerTemplate, jobId?: string): string[] {
  const extra = parseExtraOptions(t.extraOptions);
  if (!extra.ok) throw new Error(`Ungültige Extra-Optionen: ${extra.params.token}`);
  const args = [
    "run", "-d", "--name", t.containerName,
    "--label", `${MANAGED_LABEL}=true`,
    "--label", `${TEMPLATE_LABEL}=${t.id}`,
    ...(jobId ? ["--label", `${JOB_LABEL}=${jobId}`] : []),
    "--restart", t.restart,
  ];
  for (const p of t.ports) args.push("-p", p.bind === "local" ? `127.0.0.1::${p.containerPort}` : String(p.containerPort));
  for (const e of t.env) args.push("-e", `${e.name}=${e.value}`);
  args.push(...extra.args, imageTagOf(t));
  return args;
}

const PLAIN = /^[A-Za-z0-9_./:=@%+,-]+$/;

/** Befehl nur zur Anzeige (Argumente bei Bedarf in Anführungszeichen); ausgeführt wird er nie als Zeichenkette. */
export function previewCommand(t: DockerTemplate): { command: string; dangerous: boolean; exposed: boolean } {
  const extra = parseExtraOptions(t.extraOptions);
  if (!extra.ok) throw new Error(`Ungültige Extra-Optionen: ${extra.params.token}`);
  const command = ["docker", ...buildRunArgs(t, "JOB-ID")].map((a) => (PLAIN.test(a) ? a : shq(a))).join(" ");
  return { command, dangerous: extra.dangerous, exposed: t.ports.some((p) => p.bind === "all") };
}

const PASSWORD_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

/** 20 Zeichen ohne verwechselbare Zeichen (kein I, l, 1, O, 0). */
export function generatePassword(): string {
  let s = "";
  for (let i = 0; i < 20; i++) s += PASSWORD_CHARS[randomInt(PASSWORD_CHARS.length)];
  return s;
}
