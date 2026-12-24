import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { DockerError, isContainerId, type DockerContainer, type DockerDriver, type DockerErrorCode } from "./dockerDriver.js";
import { DockerJobs } from "./dockerJobs.js";
import { parseExtraOptions } from "./dockerOptions.js";
import { previewCommand } from "./dockerRun.js";
import { cleanTemplates, hasStoredTemplates, loadTemplates, resetTemplates, saveTemplates, type DockerTemplate } from "./dockerTemplates.js";
import { sendError } from "./errors.js";
import type { RequirementProblem } from "./sessionTargets.js";
import { parseHostId } from "./tmuxSessions.js";

// Docker-Routen: Vorlagen (für alle Hosts gemeinsam) und Container je Host. Der Browser schickt nur Vorlagen- und
// Container-IDs. Verändert werden nur Container, deren Marker (Label) Docker unmittelbar vor der Aktion bestätigt.

const LIST_CACHE_MS = 3_000;
// Eine volle Liste (20 Vorlagen mit je 20 000 Zeichen Dockerfile und 30 Umgebungswerten) überschreitet die Vorgabe von 1 MiB.
const TEMPLATES_BODY_LIMIT = 8 * 1024 * 1024;

export interface DockerRoutesConfig {
  /** Docker-Zugang eines Hosts (0 = dieser Pi); undefined, wenn es den Host nicht gibt. */
  resolve(hostNum: number): DockerDriver | undefined;
  /** Warum Docker auf dem Host nicht nutzbar ist; undefined = bereit. */
  problem(hostNum: number): Promise<RequirementProblem | undefined>;
  /** Öffentlicher SSH-Schlüssel der App (für Vorlagen mit `sshKeyUser`). */
  publicKey(): Promise<string>;
  /** Meldet geänderte und entfernte Hosts (nach der Änderung in der Datenbank). */
  onHostChanged(listener: (hostNum: number) => void): void;
}

type HostParams = { id: string };
type ContainerParams = HostParams & { cid: string };

/** Fehler von Docker als Antwort: nur der Code, nie die Meldung (sie kann Text des Hosts enthalten). */
function sendDockerError(reply: FastifyReply, code: DockerErrorCode): FastifyReply {
  switch (code) {
    case "docker.unreachable":
      return sendError(reply, 502, "docker.unreachable", "Docker on the host cannot be reached.");
    case "docker.timeout":
      return sendError(reply, 504, "docker.timeout", "Docker did not answer in time.");
    default:
      return sendError(reply, 502, "docker.failed", "The Docker command failed.");
  }
}

/** Prüft die Freitext-Optionen; bei einem Fehler ist die Antwort schon gesendet (Rückgabe wahr). */
function rejectBadOptions(reply: FastifyReply, templates: DockerTemplate[]): boolean {
  for (const t of templates) {
    const r = parseExtraOptions(t.extraOptions);
    if (r.ok) continue;
    sendError(reply, 400, "docker.badOption", `Docker option not allowed or not known: ${r.params.token}`, r.params);
    return true;
  }
  return false;
}

export function registerDocker(app: FastifyInstance, db: DatabaseSync, cfg: DockerRoutesConfig): void {
  // Eine Instanz für alle Hosts, damit die Obergrenze gleichzeitiger Builds insgesamt gilt.
  const jobs = new DockerJobs();

  const needReauth = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (req.reauthed) return false;
    sendError(reply, 403, "common.reauth", "Please confirm again.");
    return true;
  };

  // Im Log nur Kennungen und Ergebnis, nie Dockerfile, Umgebungswerte, Passwörter oder Meldungen von Docker.
  // `host` ist überall die Host-Nummer als Text wie bei den Aufträgen („0“ = dieser Pi).
  const who = (req: FastifyRequest) => ({ user: req.user?.id, ip: req.ip });

  // Alles, was eine Route wirft: Fehler von Docker mit ihrem Code, Unerwartetes als `docker.failed`. Die Meldung eines
  // unerwarteten Fehlers steht nur im Log. Schemafehler und andere 4xx von Fastify gehen an die allgemeine Behandlung.
  const onError = (action: string) => ({
    errorHandler: (err: Error & { validation?: unknown; statusCode?: number }, req: FastifyRequest, reply: FastifyReply) => {
      if (err.validation || (err.statusCode !== undefined && err.statusCode < 500)) return void reply.send(err);
      const { id, cid } = req.params as Partial<ContainerParams>;
      const num = parseHostId(id);
      const entry = { action, ...(id !== undefined && num !== undefined ? { host: String(num) } : {}), ...(cid ? { container: cid } : {}), ...who(req) };
      if (err instanceof DockerError) {
        app.log.warn({ ...entry, result: err.code }, "Docker");
        return void sendDockerError(reply, err.code);
      }
      app.log.error({ ...entry, result: "docker.failed", err }, "Docker: unerwarteter Fehler");
      return void sendDockerError(reply, "docker.failed");
    },
  });

  // --- Vorlagen ---

  const templatesView = () => ({ templates: loadTemplates(db), defaults: !hasStoredTemplates(db) });

  app.get("/api/docker/templates", onError("templates.read"), async () => templatesView());

  app.put(
    "/api/docker/templates",
    {
      ...onError("templates.save"),
      bodyLimit: TEMPLATES_BODY_LIMIT,
      schema: { body: { type: "object", required: ["templates"], additionalProperties: false, properties: { templates: { type: "array" } } } },
    },
    async (req, reply) => {
      if (needReauth(req, reply)) return reply;
      const list = cleanTemplates((req.body as { templates: unknown[] }).templates);
      if (!Array.isArray(list)) {
        const at = list.params?.n === undefined ? "The template list is invalid" : `Template ${list.params.n} is invalid`;
        return sendError(reply, 400, list.error, `${at} (${list.error}).`, list.params);
      }
      if (rejectBadOptions(reply, list)) return reply;
      saveTemplates(db, list);
      app.log.info({ action: "templates.save", count: list.length, ...who(req), result: "ok" }, "Docker");
      return templatesView();
    },
  );

  app.delete("/api/docker/templates", onError("templates.reset"), async (req, reply) => {
    if (needReauth(req, reply)) return reply;
    resetTemplates(db);
    app.log.info({ action: "templates.reset", ...who(req), result: "ok" }, "Docker");
    return templatesView();
  });

  // --- Container je Host ---

  // Nur für die Anzeige: gleichzeitige Abfragen teilen sich einen Aufruf. Aktionen fragen Docker immer frisch.
  const lists = new Map<number, { at: number; value: Promise<DockerContainer[]> }>();
  cfg.onHostChanged((n) => {
    lists.delete(n);
    // Nur bei einem entfernten Host: Nach einer bloßen Änderung (z. B. Name) bleibt etwa das Einmal-Passwort abrufbar.
    if (!cfg.resolve(n)) jobs.dropHost(String(n));
  });
  function cachedList(hostNum: number, driver: DockerDriver): Promise<DockerContainer[]> {
    const now = Date.now();
    const hit = lists.get(hostNum);
    if (hit && now - hit.at <= LIST_CACHE_MS) return hit.value;
    const value = driver.list();
    lists.set(hostNum, { at: now, value });
    value.catch(() => {
      if (lists.get(hostNum)?.value === value) lists.delete(hostNum);
    });
    return value;
  }
  // Nach der Aktion (onSend), damit eine währenddessen geholte Liste nicht mit altem Stand stehen bleibt.
  const clearList = {
    onSend: async (req: FastifyRequest) => {
      const n = parseHostId((req.params as HostParams).id);
      if (n !== undefined) lists.delete(n);
    },
  };

  /** Host auflösen; unbekannt → 404 ist schon gesendet. */
  function hostOf(req: FastifyRequest, reply: FastifyReply): { num: number; driver: DockerDriver } | undefined {
    const num = parseHostId((req.params as HostParams).id);
    const driver = num === undefined ? undefined : cfg.resolve(num);
    if (num === undefined || !driver) {
      sendError(reply, 404, "hosts.notFound", "Host not found.");
      return undefined;
    }
    return { num, driver };
  }

  /** Wie `hostOf`, verlangt aber nutzbares Docker (sonst 409 mit dem Grund). */
  async function readyHost(req: FastifyRequest, reply: FastifyReply) {
    const host = hostOf(req, reply);
    if (!host) return undefined;
    const p = await cfg.problem(host.num);
    if (p) {
      sendError(reply, 409, p.code, p.message, p.params);
      return undefined;
    }
    return host;
  }

  function templateOf(id: string, reply: FastifyReply): DockerTemplate | undefined {
    const t = loadTemplates(db).find((x) => x.id === id);
    if (!t) {
      sendError(reply, 404, "docker.templateNotFound", "Template not found.");
      return undefined;
    }
    return rejectBadOptions(reply, [t]) ? undefined : t;
  }

  app.get("/api/hosts/:id/docker/containers", onError("list"), async (req, reply) => {
    const host = await readyHost(req, reply);
    if (!host) return reply;
    return { containers: await cachedList(host.num, host.driver) };
  });

  app.get(
    "/api/hosts/:id/docker/preview",
    { ...onError("preview"), schema: { querystring: { type: "object", required: ["templateId"], properties: { templateId: { type: "string" } } } } },
    async (req, reply) => {
      if (!hostOf(req, reply)) return reply;
      const t = templateOf((req.query as { templateId: string }).templateId, reply);
      return t ? previewCommand(t) : reply;
    },
  );

  app.post(
    "/api/hosts/:id/docker/deploy",
    {
      ...onError("deploy"),
      ...clearList,
      schema: { body: { type: "object", required: ["templateId"], additionalProperties: false, properties: { templateId: { type: "string" } } } },
    },
    async (req, reply) => {
      if (needReauth(req, reply)) return reply;
      const host = await readyHost(req, reply);
      if (!host) return reply;
      const template = templateOf((req.body as { templateId: string }).templateId, reply);
      if (!template) return reply;
      const origin = who(req);
      const entry = { action: "deploy", host: String(host.num), template: template.id, ...origin };
      const r = jobs.start({
        hostKey: String(host.num),
        template,
        driver: host.driver,
        publicKey: cfg.publicKey,
        log: (msg, extra) => {
          // Der Auftrag läuft nach der Antwort weiter: Mit jedem Schritt kann die gemerkte Liste veraltet sein.
          lists.delete(host.num);
          app.log.info({ ...extra, ...origin }, msg);
        },
      });
      if ("busy" in r) {
        app.log.info({ ...entry, result: "docker.busy" }, "Docker");
        return sendError(reply, 409, "docker.busy", "This template is already being deployed on the host.");
      }
      app.log.info({ ...entry, result: "started" }, "Docker");
      return reply.code(202).send(r);
    },
  );

  // Kein HEAD: Der Abruf eines fertigen Auftrags verbraucht das Einmal-Passwort.
  app.get("/api/hosts/:id/docker/jobs/:jobId", { ...onError("job"), exposeHeadRoute: false }, async (req, reply) => {
    const host = hostOf(req, reply);
    if (!host) return reply;
    const view = jobs.get(String(host.num), (req.params as { jobId: string }).jobId);
    return view ?? sendError(reply, 404, "docker.jobNotFound", "Deployment not found (it is kept for 10 minutes).");
  });

  /** Führt eine Aktion nur an einem Container aus, dessen Marker Docker gerade bestätigt hat. */
  async function onManaged<T>(
    action: string,
    req: FastifyRequest,
    reply: FastifyReply,
    run: (driver: DockerDriver, cid: string, image: string) => Promise<T>,
  ): Promise<T | FastifyReply> {
    const host = await readyHost(req, reply);
    if (!host) return reply;
    const { cid } = req.params as ContainerParams;
    if (!isContainerId(cid)) return sendError(reply, 400, "docker.badId", "Invalid container ID.");
    const c = await host.driver.inspect(cid);
    const log = (result: string) =>
      app.log.info(
        { action, host: String(host.num), container: c?.id ?? cid, ...(c?.templateId ? { template: c.templateId } : {}), ...who(req), result },
        "Docker",
      );
    if (!c) {
      log("docker.notFound");
      return sendError(reply, 404, "docker.notFound", "Container not found.");
    }
    if (!c.managed) {
      log("docker.notManaged");
      return sendError(reply, 403, "docker.notManaged", "This container was not deployed by SessionHarbor.");
    }
    // Ab hier nur noch die volle ID von Docker: Der Text aus dem Browser könnte auch auf einen anderen Container passen.
    const out = await run(host.driver, c.id, c.image);
    log("ok");
    return out;
  }

  app.post("/api/hosts/:id/docker/containers/:cid/stop", { ...onError("stop"), ...clearList }, (req, reply) =>
    onManaged("stop", req, reply, async (driver, cid) => {
      await driver.stop(cid);
      return { ok: true };
    }),
  );

  app.post("/api/hosts/:id/docker/containers/:cid/restart", { ...onError("restart"), ...clearList }, (req, reply) =>
    onManaged("restart", req, reply, async (driver, cid) => {
      await driver.restart(cid);
      return { ok: true };
    }),
  );

  app.delete(
    "/api/hosts/:id/docker/containers/:cid",
    { ...onError("remove"), ...clearList, schema: { querystring: { type: "object", properties: { image: { type: "string", enum: ["0", "1"] } } } } },
    async (req, reply) => {
      if (needReauth(req, reply)) return reply;
      const withImage = (req.query as { image?: string }).image === "1";
      return onManaged("remove", req, reply, async (driver, cid, image) => {
        await driver.remove(cid);
        if (!withImage) return { imageKept: false };
        // Nur Images, die die App selbst gebaut hat.
        if (!image.startsWith("sessionharbor/")) return { imageKept: true };
        try {
          return { imageKept: !(await driver.removeImage(image)) };
        } catch (err) {
          // Der Container ist schon weg, die Anfrage ist also nicht gescheitert: nur das Image bleibt.
          const entry = { action: "removeImage", host: String(parseHostId((req.params as HostParams).id)), container: cid, ...who(req) };
          if (err instanceof DockerError) app.log.warn({ ...entry, result: err.code }, "Docker");
          else app.log.error({ ...entry, result: "docker.failed", err }, "Docker: unerwarteter Fehler");
          return { imageKept: true };
        }
      });
    },
  );
}
