import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { finished, pipeline, Transform, type Readable } from "node:stream";
import { sendError } from "./errors.js";
import { LOCAL_HOST_ID } from "./hosts.js";
import { FILES_IDLE_MS, FilesError, joinRel, parseName, parseRel, type FilesErrorCode } from "./filesPath.js";
import { LOCAL_HOST_NUM, type SessionFiles, type TargetResolver } from "./sessionTargets.js";

// HTTP-Schnittstellen des Datei-Explorers. Die Wurzel kommt immer aus der Datenbank (Session → Host und Ordner), nie
// aus der Anfrage; der Browser schickt nur Pfade relativ dazu.

export interface FilesConfig {
  /** Ziel einer Session je Host (0 = dieser Pi). */
  resolve: TargetResolver;
  maxUploadBytes: number;
  /** Höchstzahl gleichzeitiger Datenströme (Downloads und Uploads zusammen). */
  maxStreams?: number;
  /** Bewegt sich so lange kein Byte, wird eine Übertragung abgebrochen (Vorgabe 60 s). */
  idleMs?: number;
}

/**
 * Fehlerantwort zu einem Fehler der Dateischicht. Die Texte stehen hier, weil die Meldung des Fehlers selbst Pfade
 * enthalten kann; je Code ein eigener Aufruf, damit der Übersetzungstest des Frontends alle Codes findet.
 */
function failWith(reply: FastifyReply, err: unknown, host = false): FastifyReply {
  const code: FilesErrorCode = err instanceof FilesError ? err.code : "ioError";
  switch (code) {
    case "notFound":
      return sendError(reply, 404, "files.notFound", "File or folder not found.");
    case "exists":
      return sendError(reply, 409, "files.exists", "A file or folder with this name already exists.");
    case "outsideRoot":
      return sendError(reply, 403, "files.outsideRoot", "The path leads outside the project folder.");
    case "invalidName":
      return sendError(reply, 400, "files.invalidName", "The name or path is not allowed.");
    case "rootForbidden":
      if (host) return sendError(reply, 400, "files.rootForbiddenHost", "This is not possible for the root folder itself.");
      return sendError(reply, 400, "files.rootForbidden", "This is not possible for the project folder itself.");
    case "tooLarge":
      return sendError(reply, 413, "files.tooLarge", "Too large: the limit for one transfer has been exceeded.");
    case "tooManyEntries":
      return sendError(reply, 413, "files.tooManyEntries", "This folder has too many entries to list (more than 100,000).");
    case "notADirectory":
      return sendError(reply, 409, "files.notADirectory", "This is not a folder.");
    case "isDirectory":
      return sendError(reply, 400, "files.isDirectory", "This is a folder, not a file.");
    case "intoItself":
      return sendError(reply, 400, "files.intoItself", "A folder cannot be moved into itself.");
    case "hostUnreachable":
      return sendError(reply, 502, "files.hostUnreachable", "The host is not reachable.");
    case "ioError":
      reply.log.error({ err }, "Dateizugriff fehlgeschlagen");
      // Ab `/` ist der häufigste Grund ein Ordner ohne Rechte.
      if (host) return sendError(reply, 500, "files.ioErrorHost", "The file operation failed, often because of missing permissions.");
      return sendError(reply, 500, "files.ioError", "The file operation failed.");
  }
}

/** Kopfzeile für den Download: `filename` nur mit harmlosem ASCII, der echte Name steht kodiert in `filename*`. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/gu, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Beendet eine Übertragung, bei der `ms` lang kein Byte über die Verbindung geht (Gegenseite ohne Verbindungsende
 * verschwunden, Quelle hängt). Die Zeitgrenze des Sockets zählt beide Richtungen und auch das Abfließen gepufferter
 * Daten. Das Schließen der Verbindung räumt den Rest auf: Der Upload bricht ab, der gesendete Strom wird zerstört.
 */
function watchIdle(req: FastifyRequest, reply: FastifyReply, ms: number, onIdle: () => void): void {
  const { socket } = req.raw;
  if (typeof socket.setTimeout !== "function") return; // `inject` in Tests hat keinen echten Socket
  const idle = () => {
    stop();
    onIdle();
    socket.destroy();
  };
  const stop = () => {
    socket.off("timeout", idle);
    socket.setTimeout(0);
    reply.raw.off("finish", stop).off("close", stop);
  };
  socket.on("timeout", idle);
  socket.setTimeout(ms);
  // Vor dem eigenen `finish` von Node, das danach die Frist für Keep-Alive setzt; die darf hier nicht verloren gehen.
  reply.raw.prependListener("finish", stop);
  reply.raw.once("close", stop);
}

/**
 * Zählt die Bytes. Mit `size` bricht er ab, wenn es nicht genau so viele sind: Die Länge steht dann schon in der
 * Kopfzeile. `ended` sagt, ob die Quelle vollständig durchgelaufen ist.
 */
function counter(size?: number) {
  const state = { bytes: 0, ended: false };
  const mismatch = () => new FilesError("ioError", "file changed while reading");
  const stream = new Transform({
    transform(chunk: Buffer, _enc, done) {
      state.bytes += chunk.length;
      if (size !== undefined && state.bytes > size) done(mismatch());
      else done(null, chunk);
    },
    flush(done) {
      if (size !== undefined && state.bytes !== size) return done(mismatch());
      state.ended = true;
      done();
    },
  });
  return { stream, state };
}

const text = { type: "string" };

export function registerFiles(app: FastifyInstance, db: DatabaseSync, cfg: FilesConfig): void {
  const max = cfg.maxStreams ?? 6;
  const idleMs = cfg.idleMs ?? FILES_IDLE_MS;
  let open = 0;

  /**
   * Belegt einen Platz für einen Datenstrom; `undefined`, wenn keiner frei ist. Spätestens mit dem Ende der Antwort
   * oder der Verbindung wird er frei, auch wenn die Dateischicht noch hängt. Mehrfaches Freigeben schadet nicht.
   */
  function takeSlot(reply: FastifyReply): (() => void) | undefined {
    if (open >= max) return undefined;
    open++;
    let held = true;
    const release = () => {
      if (held) open--;
      held = false;
    };
    finished(reply.raw, release); // meldet auch eine schon geschlossene Verbindung
    return release;
  }

  const busy = (reply: FastifyReply) =>
    sendError(reply, 429, "files.busy", "Too many transfers at the same time. Please try again shortly.");

  interface Context {
    files: SessionFiles;
    /** Letzter Teil des Projektordners. */
    folderName: string;
    /** Nur bei Host-Dateien. */
    home?: () => Promise<string>;
    /** Nur Aktion, Session, Host, Benutzer, relativer Pfad und Bytes, nie Inhalte. */
    log(action: string, path: string, extra?: { bytes?: number; complete?: boolean }): void;
    /** Wie `log`, als Warnung: Die Übertragung stand still und wurde beendet. */
    warnIdle(action: string, path: string): void;
  }

  /** Dateischicht der Session aus der Adresse; `undefined`, wenn die Antwort schon gesendet ist. */
  function resolveSession(req: FastifyRequest, reply: FastifyReply): Context | undefined {
    const id = Number((req.params as { id: number }).id);
    const row = db.prepare("SELECT name, folder, host_id FROM tmux_sessions WHERE id = ?").get(id) as
      | { name: string; folder: string; host_id: number }
      | undefined;
    const target = row && cfg.resolve(row.host_id);
    if (!row || !target) {
      sendError(reply, 404, "files.sessionNotFound", "Claude Code session not found.");
      return undefined;
    }
    return context(req, target.files(row.folder), row.folder.split("/").pop()!, { session: row.name, host: row.host_id });
  }

  /** Wie `resolveSession`, ab `/`: nur mit der frischen Bestätigung der Shell. */
  function resolveHost(req: FastifyRequest, reply: FastifyReply): Context | undefined {
    if (!req.reauthed) {
      sendError(reply, 403, "common.reauth", "Please confirm again.");
      return undefined;
    }
    const { id } = req.params as { id: string };
    const hostNum = id === LOCAL_HOST_ID ? LOCAL_HOST_NUM : /^[1-9]\d*$/.test(id) ? Number(id) : undefined;
    const target = hostNum === undefined ? undefined : cfg.resolve(hostNum);
    if (!target) {
      sendError(reply, 404, "files.hostNotFound", "Host not found.");
      return undefined;
    }
    return context(req, target.rootFiles(), "files", { host: hostNum }, () => target.home());
  }

  function context(req: FastifyRequest, files: SessionFiles, folderName: string, where: object, home?: () => Promise<string>): Context {
    const fields = (action: string, path: string) => ({ action, ...where, user: req.user?.username, path });
    return {
      files,
      folderName,
      home,
      log: (action, path, extra) => req.log.info({ ...fields(action, path), ...extra }, "files"),
      warnIdle: (action, path) => req.log.warn({ ...fields(action, path), complete: false }, "files: Übertragung ohne Fortschritt beendet"),
    };
  }

  /**
   * Gemeinsamer Ablauf von Download und Archiv: Platz belegen, Leerlauf überwachen, Quelle öffnen und senden.
   * Fastify schreibt die Kopfzeilen erst mit dem ersten Byte des Stroms. Scheitert die Quelle vorher, antwortet die
   * Fehlerbehandlung unten normal (404, 413 …); so kommt auch die Vorabprüfung von `archive` ohne eigenen Schritt aus.
   */
  async function sendDownload(
    { log, warnIdle }: Context,
    req: FastifyRequest,
    reply: FastifyReply,
    action: string,
    path: string,
    start: () => Promise<{ name: string; type: string; size?: number; stream: Readable }>,
  ): Promise<FastifyReply> {
    const release = takeSlot(reply);
    if (!release) return busy(reply);
    watchIdle(req, reply, idleMs, () => {
      release();
      warnIdle(action, path);
    });
    try {
      const { name, type, size, stream } = await start();
      const counted = counter(size);
      // `close` kommt immer: am Ende, bei einem Fehler der Quelle und wenn der Browser abbricht (Fastify zerstört
      // dann den gesendeten Strom, `pipeline` damit auch die Quelle).
      counted.stream.once("close", release);
      // Erst mit der Antwort steht fest, ob alles hinausging: Der gezählte Strom endet schon vor dem letzten Senden.
      finished(reply.raw, (err) => {
        const { bytes, ended } = counted.state;
        log(action, path, { bytes, complete: !err && ended });
      });
      pipeline(stream, counted.stream, () => {});
      if (size !== undefined) reply.header("content-length", size);
      return reply
        .headers({
          "content-type": type,
          "content-disposition": contentDisposition(name),
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
          // Sonst puffert nginx bis 1 GB, liest dann nicht weiter, und die Leerlauf-Grenze beendet den Download.
          "x-accel-buffering": "no",
        })
        .send(counted.stream);
    } catch (err) {
      release();
      throw err;
    }
  }

  type Handler = (ctx: Context, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  type Resolve = (req: FastifyRequest, reply: FastifyReply) => Context | undefined;

  /** Dieselben Routen für Sessions und Hosts. Eigener Kontext, damit Fehlerbehandlung und Parser nirgends sonst gelten. */
  const mount = (base: string, idSchema: object, resolve: Resolve, host: boolean) => void app.register(async (scope) => {
    const params = { type: "object", required: ["id"], properties: { id: idSchema } };
    const query = (properties: object, required: string[] = []) => ({ params, querystring: { type: "object", required, properties } });
    const body = (properties: object) => ({ params, body: { type: "object", required: Object.keys(properties), properties } });
    /** Gemeinsamer Rahmen: Ziel auflösen, Fehler der Dateischicht (auch synchrone) übersetzen. */
    const route = (handler: Handler) => async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const ctx = resolve(req, reply);
        return ctx ? await handler(ctx, req, reply) : reply;
      } catch (err) {
        return failWith(reply, err, host);
      }
    };

    // Hier landet nur, was nicht aus den Handlern kommt: Ein Download scheitert vor dem ersten Byte (danach bricht
    // Fastify die Verbindung ab) oder Fastify lehnt die Anfrage ab (Schema, Inhaltstyp), das bleibt wie überall.
    scope.setErrorHandler((err, _req, reply) => {
      if (!(err instanceof FilesError) && (err as { statusCode?: number }).statusCode) return reply.send(err);
      for (const name of ["content-disposition", "content-length", "content-type"]) {
        reply.removeHeader(name);
        reply.raw.removeHeader(name);
      }
      return failWith(reply, err, host);
    });

    if (host) {
      scope.get(`${base}/home`, { schema: { params } }, route(async (ctx) => ({ path: (await ctx.home!()).slice(1) })));
    }

    scope.get(
      base,
      { schema: query({ path: text }) },
      route(async ({ files }, req) => {
        const rel = parseRel((req.query as { path?: string }).path ?? "", { allowRoot: true });
        const { entries, skipped } = await files.list(rel);
        return { path: joinRel(rel), entries, skipped };
      }),
    );

    scope.get(
      `${base}/download`,
      // Kein HEAD: Fastify würde dafür die ganze Datei lesen und verwerfen.
      { exposeHeadRoute: false, schema: query({ path: text }, ["path"]) },
      route(async (ctx, req, reply) => {
        const rel = parseRel((req.query as { path: string }).path);
        return sendDownload(ctx, req, reply, "download", joinRel(rel), async () => ({
          name: rel[rel.length - 1]!,
          type: "application/octet-stream",
          ...(await ctx.files.read(rel)),
        }));
      }),
    );

    scope.get(
      `${base}/archive`,
      { exposeHeadRoute: false, schema: query({ path: { type: "array", maxItems: 100, items: text } }) },
      route(async (ctx, req, reply) => {
        const rels = ((req.query as { path?: string[] }).path ?? []).map((p) => parseRel(p));
        if (rels.length === 0) throw new FilesError("invalidName", "nothing selected");
        return sendDownload(ctx, req, reply, "archive", rels.map(joinRel).join(", "), async () => {
          const [first] = rels;
          const single = rels.length === 1 && (await ctx.files.stat(first!)).type === "dir";
          const name = single ? first![first!.length - 1]! : ctx.folderName;
          return { name: `${name}.zip`, type: "application/zip", stream: ctx.files.archive(rels) };
        });
      }),
    );

    scope.post(
      `${base}/mkdir`,
      { schema: body({ path: text }) },
      route(async ({ files, log }, req) => {
        const rel = parseRel((req.body as { path: string }).path);
        await files.mkdir(rel);
        log("mkdir", joinRel(rel));
        return { ok: true };
      }),
    );

    scope.post(
      `${base}/rename`,
      { schema: body({ from: text, to: text }) },
      route(async ({ files, log }, req) => {
        const b = req.body as { from: string; to: string };
        const from = parseRel(b.from);
        const to = parseRel(b.to);
        await files.rename(from, to);
        log("rename", `${joinRel(from)} -> ${joinRel(to)}`);
        return { ok: true };
      }),
    );

    scope.post(
      `${base}/delete`,
      { schema: body({ paths: { type: "array", minItems: 1, maxItems: 100, items: text } }) },
      route(async ({ files, log }, req) => {
        // Erst alle Pfade prüfen, dann löschen; beim ersten Fehler ist Schluss.
        const rels = (req.body as { paths: string[] }).paths.map((p) => parseRel(p));
        // Bei einem Fehler ist beim ersten Schluss; was davor gelöscht war, steht im Log. Auf Fremdhosts ein ssh-Aufruf für alle.
        await files.removeMany(rels, (rel) => log("delete", joinRel(rel)));
        return { ok: true };
      }),
    );

    void scope.register(async (up) => {
      // Der Körper bleibt ein Strom und wird nie gepuffert; andere Inhaltstypen lehnt Fastify hier mit 415 ab.
      up.removeAllContentTypeParsers();
      up.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

      const handle = route(async ({ files, log, warnIdle }, req, reply) => {
        const q = req.query as { path?: string; name: string; overwrite?: string };
        const rel = [...parseRel(q.path ?? "", { allowRoot: true }), parseName(q.name)];
        if (Number(req.headers["content-length"] ?? 0) > cfg.maxUploadBytes) {
          throw new FilesError("tooLarge", "content-length above the limit");
        }
        const release = takeSlot(reply);
        if (!release) return busy(reply);
        let idle = false;
        watchIdle(req, reply, idleMs, () => {
          idle = true;
          release();
          warnIdle("upload", joinRel(rel));
        });
        try {
          // req.raw statt req.body: Ohne Inhalt und Inhaltstyp gibt es keinen body, der Strom ist dann einfach leer.
          const { size } = await files.write(rel, req.raw, { overwrite: q.overwrite === "1", maxBytes: cfg.maxUploadBytes });
          log("upload", joinRel(rel), { bytes: size, complete: true });
          return { name: q.name, size };
        } catch (err) {
          // Verbindung mitten im Upload weg: kein Fehler der Dateischicht, und eine Antwort kommt nicht mehr an.
          if (!req.raw.destroyed || req.raw.complete) throw err;
          if (!idle) log("upload", joinRel(rel), { complete: false });
          return reply.hijack();
        } finally {
          release();
        }
      });

      up.put(
        `${base}/upload`,
        { schema: query({ path: text, name: text, overwrite: text }, ["name"]) },
        async (req, reply) => {
          try {
            return await handle(req, reply);
          } finally {
            // Nach einem Fehler steht der Rest noch aus. Er wird verworfen, sonst hinge die Verbindung und der Browser
            // sähe statt der Antwort (409, 413 …) nur einen Netzwerkfehler. Nach einem Erfolg wirkungslos.
            req.raw.resume();
          }
        },
      );
    });
  });

  mount("/api/sessions/:id/files", { type: "integer", minimum: 1 }, resolveSession, false);
  mount("/api/hosts/:id/files", { type: "string", maxLength: 12 }, resolveHost, true);
}
