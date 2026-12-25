import { randomUUID } from "node:crypto";
import { DockerError, type DockerDriver } from "./dockerDriver.js";
import type { DockerTemplate } from "./dockerTemplates.js";
import { buildRunArgs, generatePassword, imageTagOf } from "./dockerRun.js";
import { Limiter, LimiterFull } from "./limiter.js";

// Deploy-Aufträge: Ein Container aus einer Vorlage wird im Hintergrund angelegt (Name prüfen, Image bauen oder laden, starten,
// Anmeldung einrichten). Der Browser fragt den Stand ab. Das Einmal-Passwort liegt nur bis zum ersten Abruf
// des fertigen Auftrags im Speicher und steht nie in Log, Argumenten oder Aufrufen von `docker`.
export type JobState = "building" | "starting" | "configuring" | "done" | "error";

export interface JobView {
  state: JobState;
  lines: string[];
  code?: string;
  container?: { id: string; name: string; ports: { container: number; host: number }[] };
  secret?: { user: string; password: string };
}

interface Job {
  hostKey: string;
  key: string;
  createdAt: number;
  /** Zeitpunkt des Endes (fertig oder Fehler); die Aufbewahrung zählt ab hier, nie während der Auftrag läuft. */
  finishedAt?: number;
  view: JobView;
}

const MAX_LINES = 20;
const MAX_JOBS = 200;
const SSH_KEY_SCRIPT = "umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys";

export interface StartArgs {
  hostKey: string;
  template: DockerTemplate;
  driver: DockerDriver;
  publicKey: () => Promise<string>;
  log: (msg: string, extra?: object) => void;
}

/** Fehler mit festem Code, damit die Oberfläche ihn übersetzen kann. */
class JobError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function codeOf(e: unknown): string {
  if (e instanceof JobError) return e.code;
  if (e instanceof LimiterFull) return "docker.busy";
  if (e instanceof DockerError) return e.code;
  return "docker.failed";
}

export class DockerJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Set<string>();
  private readonly builds: Limiter;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: { maxBuilds?: number; ttlMs?: number; now?: () => number } = {}) {
    this.builds = new Limiter(opts.maxBuilds ?? 2, 4);
    this.ttlMs = opts.ttlMs ?? 600_000;
    this.now = opts.now ?? Date.now;
  }

  start(args: StartArgs): { jobId: string } | { busy: true } {
    const key = `${args.hostKey}\n${args.template.id}`;
    if (this.running.has(key)) return { busy: true };
    this.sweep();
    const jobId = randomUUID();
    const job: Job = { hostKey: args.hostKey, key, createdAt: this.now(), view: { state: "starting", lines: [] } };
    this.jobs.set(jobId, job);
    this.running.add(key);
    this.trim();
    // Abgekoppelt: run fängt alle Fehler selbst, das letzte catch verhindert eine unbehandelte Ablehnung.
    void this.run(job, args, jobId)
      .catch(() => {
        job.view.state = "error";
        job.view.code ??= "docker.failed";
      })
      .finally(() => {
        job.finishedAt ??= this.now();
        this.running.delete(key);
      });
    return { jobId };
  }

  /** Liefert den Stand; `secret` nur beim ersten Abruf eines fertigen Auftrags. */
  get(hostKey: string, jobId: string): JobView | undefined {
    const job = this.find(hostKey, jobId);
    if (!job) return undefined;
    const v = job.view;
    const out: JobView = { ...v, lines: [...v.lines], ...(v.container ? { container: { ...v.container, ports: v.container.ports.map((p) => ({ ...p })) } } : {}) };
    if (v.state === "done" && v.secret) delete v.secret;
    return out;
  }

  /** Wie `get`, verbraucht aber das Passwort nicht (Warten in Tests). */
  peek(hostKey: string, jobId: string): { state: JobState } | undefined {
    const job = this.find(hostKey, jobId);
    return job ? { state: job.view.state } : undefined;
  }

  /**
   * Vergisst alle Aufträge eines Hosts (Host entfernt; seine Nummer kann neu vergeben werden). Laufende enden im
   * Hintergrund und geben erst dann ihre Sperre in `running` frei.
   */
  dropHost(hostKey: string): void {
    for (const [id, j] of this.jobs) if (j.hostKey === hostKey) this.jobs.delete(id);
  }

  private find(hostKey: string, jobId: string): Job | undefined {
    this.sweep();
    const job = this.jobs.get(jobId);
    return job && job.hostKey === hostKey ? job : undefined;
  }

  /** Hält höchstens MAX_JOBS Aufträge: wirft die ältesten beendeten weg, laufende nie. */
  private trim() {
    for (const [id, j] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS) break;
      if (j.view.state === "done" || j.view.state === "error") this.jobs.delete(id);
    }
  }

  private sweep() {
    const t = this.now();
    for (const [id, j] of this.jobs) {
      if (j.finishedAt !== undefined && t - j.finishedAt > this.ttlMs) this.jobs.delete(id);
    }
  }

  /**
   * Nach einem gescheiterten oder abgelaufenen `docker run` kann ein Container „Created“ zurückbleiben, ohne dass wir
   * seine ID kennen. Gefunden wird er über den Namen; entfernt wird er nur, wenn Docker ihm gerade jetzt unseren Marker
   * UND die Vorlagen-ID dieses Auftrags bestätigt (ein fremder Container gleichen Namens bleibt unangetastet).
   */
  private async leftover(driver: DockerDriver, t: DockerTemplate, jobId: string): Promise<string | undefined> {
    try {
      const c = (await driver.list()).find((x) => x.name === t.containerName);
      if (!c) return undefined;
      const info = await driver.inspect(c.id);
      return info && info.managed && info.templateId === t.id && info.jobId === jobId ? info.id : undefined;
    } catch {
      return undefined;
    }
  }

  private async run(job: Job, a: StartArgs, jobId: string): Promise<void> {
    const { template: t, driver, log } = a;
    const view = job.view;
    const base = { host: a.hostKey, template: t.id };
    let containerId: string | undefined;
    let runStarted = false;
    let conflict = false;
    try {
      if (await driver.nameTaken(t.containerName)) throw new JobError("docker.nameTaken");

      // Bauen oder Laden: beides kann Minuten dauern und teilt sich die Obergrenze gleichzeitiger Aufgaben.
      view.state = "building";
      const src = t.source;
      const onLine = (line: string) => {
        view.lines.push(line);
        if (view.lines.length > MAX_LINES) view.lines.splice(0, view.lines.length - MAX_LINES);
      };
      await this.builds.run(() =>
        src.kind === "dockerfile" ? driver.build(imageTagOf(t), src.dockerfile, onLine) : driver.pull(src.image, onLine),
      );
      log(`docker deploy: ${src.kind === "dockerfile" ? "build" : "pull"} ok`, base);

      view.state = "starting";
      runStarted = true;
      try {
        containerId = await driver.run(buildRunArgs(t, jobId));
      } catch (e) {
        // Namenskonflikt: der Container gehört einem anderen (zwischen Namensprüfung und Start entstanden), nichts aufräumen.
        if (e instanceof DockerError && /already in use|conflict/i.test(e.message)) {
          conflict = true;
          throw new JobError("docker.nameTaken");
        }
        throw e;
      }
      log("docker deploy: run ok", { ...base, container: containerId });
      const hostPorts = await driver.hostPorts(containerId);
      const ports = t.ports.flatMap((p) => {
        const host = hostPorts.get(p.containerPort);
        return host === undefined ? [] : [{ container: p.containerPort, host }];
      });

      let secret: JobView["secret"];
      if (t.passwordUser || t.sshKeyUser) view.state = "configuring";
      if (t.passwordUser) {
        const password = generatePassword();
        await driver.exec(containerId, ["chpasswd"], { input: `${t.passwordUser}:${password}\n` });
        secret = { user: t.passwordUser, password };
      }
      if (t.sshKeyUser) {
        const key = await a.publicKey();
        await driver.exec(containerId, ["sh", "-c", SSH_KEY_SCRIPT], { user: t.sshKeyUser, input: key + "\n" });
      }

      view.container = { id: containerId, name: t.containerName, ports };
      if (secret) view.secret = secret;
      view.state = "done";
      log("docker deploy: done", { ...base, container: containerId });
    } catch (e) {
      const code = codeOf(e);
      if (runStarted && !conflict && !containerId) containerId = await this.leftover(driver, t, jobId);
      if (containerId) {
        try {
          await driver.remove(containerId);
          log("docker deploy: cleanup ok", { ...base, container: containerId });
        } catch (ce) {
          log("docker deploy: cleanup failed", { ...base, container: containerId, result: codeOf(ce) });
        }
      }
      view.code = code;
      view.state = "error";
      log("docker deploy: error", { ...base, ...(containerId ? { container: containerId } : {}), result: code });
    }
  }
}
