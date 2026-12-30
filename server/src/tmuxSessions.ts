import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { sendError } from "./errors.js";
import { TmuxDuplicateError, type TmuxDriver } from "./tmux.js";
import { LOCAL_HOST_NUM, localTarget, type RemoteSupport, type SessionTarget } from "./sessionTargets.js";

export interface SessionConfig {
  tmux: TmuxDriver;
  projectsDir: string;
  claudeBin: string;
  claudeConfigFile: string;
  /** false (LOCAL_SESSIONS=0, z. B. im Docker-Image ohne Claude): keine Sessions auf dem Rechner der App, lokales tmux wird nie gefragt. */
  localSessions?: boolean;
  /** Wie lange die Liste der laufenden tmux-Sessions für die Anzeige wiederverwendet wird (ms). 0 = aus. */
  listCacheMs?: number;
  /** Wie lange die Anzeige auf einen Fremdhost wartet, bevor dessen Status „unbekannt“ ist (ms). */
  remoteListWaitMs?: number;
}

// Standard: kurz genug, dass Änderungen von außen (z. B. durch die alten Dienste) schnell auftauchen.
const DEFAULT_LIST_CACHE_MS = 3000;
// Ein langsamer oder toter Fremdhost darf die Liste des Pi nicht aufhalten (ssh braucht bis zum Fehler mehrere Sekunden).
const DEFAULT_REMOTE_LIST_WAIT_MS = 1500;
// Nach einem Fehler wird der Fremdhost für die Anzeige so lange nicht erneut abgefragt.
const REMOTE_FAIL_MEMORY_MS = 20_000;

// Wartet höchstens `ms` auf p; danach undefined. p läuft weiter (und füllt dabei den Zwischenspeicher).
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

interface Row {
  id: number;
  host_id: number;
  name: string;
  folder: string;
  autostart: number;
  resume: number;
  started_before: number;
  display_name: string | null;
}

export const DISPLAY_NAME_MAX = 60;

// Anzeigename säubern: Ränder weg, leer = keiner (null). Steuerzeichen und zu lange Namen gelten als ungültig (undefined).
export function cleanDisplayName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  if (v === "") return null;
  if ([...v].length > DISPLAY_NAME_MAX || /\p{Cc}/u.test(v)) return undefined;
  return v;
}

// tmux-Sessionnamen dürfen weder "." noch ":" enthalten; zusätzlich bewusst eng gehalten.
const NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$";

export type SessionStatus = "läuft" | "beendet" | "unbekannt";

// hostId im Browser: „pi“ für diesen Pi, sonst die Host-Nummer als Text.
export const hostIdText = (hostNum: number) => (hostNum === LOCAL_HOST_NUM ? "pi" : String(hostNum));
export const parseHostId = (id: string | undefined): number | undefined =>
  id === undefined || id === "pi" ? LOCAL_HOST_NUM : /^[1-9]\d*$/.test(id) ? Number(id) : undefined;

// running = undefined heißt: der Host war nicht erreichbar, der Zustand ist unbekannt.
function toApi(row: Row, running: Set<string> | undefined) {
  const status: SessionStatus = running === undefined ? "unbekannt" : running.has(row.name) ? "läuft" : "beendet";
  return {
    id: row.id,
    hostId: hostIdText(row.host_id),
    name: row.name,
    displayName: row.display_name,
    folder: row.folder,
    autostart: row.autostart === 1,
    resume: row.resume === 1,
    status,
  };
}

// claude startet mit --remote-control NAME (Name = tmux-Name = Remote-Name).
// Ab dem zweiten Start mit --continue, falls "Nach Reboot fortsetzen" gewählt ist.
async function claudeArgv(target: SessionTarget, row: Row): Promise<string[]> {
  const argv = [await target.claudeBin(), "--remote-control", row.name];
  if (row.resume === 1 && row.started_before === 1) argv.push("--continue");
  return argv;
}

// trust: nur für Ordner, die die App gerade neu angelegt hat, nicht für bestehende (z. B. geklonte) Ordner.
async function startRow(
  db: DatabaseSync,
  target: SessionTarget,
  row: Row,
  log: FastifyBaseLogger,
  trust = false,
): Promise<void> {
  const cwd = await target.prepareFolder(row.folder, trust, log);
  await target.tmux.start(row.name, cwd, await claudeArgv(target, row));
  db.prepare("UPDATE tmux_sessions SET started_before = 1 WHERE id = ?").run(row.id);
}

const targetFor = (cfg: SessionConfig, remote: RemoteSupport | undefined, hostNum: number): SessionTarget | undefined =>
  hostNum === LOCAL_HOST_NUM ? localTarget(cfg) : remote?.resolve(hostNum);

// Beim Start der App: alle Autostart-Sessions anlegen, die nicht laufen (zuerst dieser Pi, dann die Fremdhosts).
export async function autostartAll(
  db: DatabaseSync,
  cfg: SessionConfig,
  log: FastifyBaseLogger,
  remote?: RemoteSupport,
): Promise<void> {
  const remoteIds = (
    db.prepare("SELECT DISTINCT host_id FROM tmux_sessions WHERE autostart = 1 AND host_id <> 0 ORDER BY host_id").all() as unknown as {
      host_id: number;
    }[]
  ).map((r) => r.host_id);

  for (const hostNum of [...(cfg.localSessions === false ? [] : [LOCAL_HOST_NUM]), ...remoteIds]) {
    const target = targetFor(cfg, remote, hostNum);
    if (!target) {
      log.error({ host: hostNum }, "Autostart übersprungen: Host nicht gefunden");
      continue;
    }
    // Fehlt tmux oder ist der Host nicht erreichbar, darf die App trotzdem starten: Anmeldung, Einstellungen und
    // Host-Anzeige (die tmux als fehlend meldet) sollen weiter erreichbar sein, damit man es beheben kann.
    let running: Set<string>;
    try {
      running = await target.tmux.listNames();
    } catch (err) {
      log.error(
        { err, host: hostNum },
        hostNum === LOCAL_HOST_NUM
          ? "Autostart übersprungen: tmux ist nicht erreichbar (ist tmux installiert?)"
          : "Autostart übersprungen: Host nicht erreichbar oder tmux fehlt",
      );
      continue;
    }
    const rows = db
      .prepare("SELECT * FROM tmux_sessions WHERE autostart = 1 AND host_id = ?")
      .all(hostNum) as unknown as Row[];
    for (const row of rows) {
      if (running.has(row.name)) continue;
      try {
        await startRow(db, target, row, log);
        log.info({ session: row.name, host: hostNum }, "Autostart: Session gestartet");
      } catch (err) {
        log.error({ err, session: row.name, host: hostNum }, "Autostart fehlgeschlagen");
      }
    }
  }
}

export function registerTmuxSessions(
  app: FastifyInstance,
  db: DatabaseSync,
  cfg: SessionConfig,
  remote?: RemoteSupport,
): void {
  const idParams = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "integer", minimum: 1 } },
  };

  function find(id: number): Row | undefined {
    return db.prepare("SELECT * FROM tmux_sessions WHERE id = ?").get(id) as unknown as
      | Row
      | undefined;
  }

  // Kurzer Zwischenspeicher nur für die Anzeige (GET /api/sessions), je Host: Jede Abfrage startet einen
  // tmux-Prozess (auf dem Pi rund 300 ms, bei Fremdhosts ein SSH-Aufruf), und mehrere offene Seiten fragen alle
  // paar Sekunden. Entscheidungen (anlegen, starten, stoppen, löschen) nutzen weiter immer frische Daten,
  // damit nie eine laufende Session für beendet gehalten wird.
  const cacheMs = cfg.listCacheMs ?? DEFAULT_LIST_CACHE_MS;
  const cache = new Map<number, { at: number; names: Set<string> }>();
  const inflight = new Map<number, Promise<Set<string>>>();
  const remoteWaitMs = cfg.remoteListWaitMs ?? DEFAULT_REMOTE_LIST_WAIT_MS;
  const failedAt = new Map<number, number>();
  let generation = 0;

  function listForDisplay(hostNum: number, target: SessionTarget): Promise<Set<string>> {
    if (cacheMs <= 0) return target.tmux.listNames();
    const hit = cache.get(hostNum);
    if (hit && Date.now() - hit.at < cacheMs) return Promise.resolve(hit.names);
    // Gleichzeitige Anfragen teilen sich eine Abfrage.
    const running = inflight.get(hostNum);
    if (running) return running;
    const gen = generation;
    const p: Promise<Set<string>> = target.tmux
      .listNames()
      .then((names) => {
        // Hat sich währenddessen etwas geändert, ist das Ergebnis veraltet und wird nicht gemerkt.
        if (gen === generation) cache.set(hostNum, { at: Date.now(), names });
        return names;
      })
      .finally(() => {
        if (inflight.get(hostNum) === p) inflight.delete(hostNum);
      });
    inflight.set(hostNum, p);
    return p;
  }

  function invalidateList(): void {
    generation++;
    cache.clear();
    inflight.clear();
    failedAt.clear();
  }

  // Wird ein Fremdhost geändert (Adresse, Benutzer, Pfade), gilt der gemerkte Stand nicht mehr.
  remote?.onHostChanged(() => invalidateList());

  // Jede ändernde Anfrage leert den Speicher, bevor die Antwort beim Browser ankommt. Sonst zeigte
  // die Liste direkt nach "Stoppen" oder "Löschen" noch den alten Stand.
  app.addHook("onSend", async (req, _reply, payload) => {
    if (req.method !== "GET" && (req.routeOptions?.url ?? "").startsWith("/api/sessions")) invalidateList();
    return payload;
  });

  // Fehler beim Zugriff auf einen Fremdhost (nicht erreichbar, tmux fehlt) werden als 502 gemeldet statt als 500.
  async function onHost<T>(
    hostNum: number,
    reply: FastifyReply,
    log: FastifyBaseLogger,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await fn();
    } catch (err) {
      if (hostNum === LOCAL_HOST_NUM || err instanceof TmuxDuplicateError) throw err;
      log.error({ err, host: hostNum }, "Zugriff auf den Host fehlgeschlagen");
      const detail = err instanceof Error ? err.message : "error";
      sendError(reply, 502, "hosts.noResponse", `The host did not respond: ${detail}`, { detail });
      return undefined;
    }
  }

  app.get("/api/sessions", async () => {
    const rows = db.prepare("SELECT * FROM tmux_sessions ORDER BY name").all() as unknown as Row[];
    const hostNums = [...new Set([...(cfg.localSessions === false ? [] : [LOCAL_HOST_NUM]), ...rows.map((r) => r.host_id)])];
    // Dieser Pi: Fehler (z. B. tmux fehlt) bleiben ein 500, wie bisher. Fremdhosts: unerreichbar → Status „unbekannt“.
    const states = new Map<number, Set<string> | undefined>();
    await Promise.all(
      hostNums.map(async (hostNum) => {
        const target = targetFor(cfg, remote, hostNum);
        if (!target) return states.set(hostNum, undefined);
        if (hostNum === LOCAL_HOST_NUM) return states.set(hostNum, await listForDisplay(hostNum, target));
        // Fremdhost: kurz warten; bei Zeitüberschreitung oder Fehler „unbekannt“. Ein Fehler wird kurz gemerkt,
        // damit nicht jede Abfrage (alle 5 s) erneut auf einen toten Host wartet.
        const failed = failedAt.get(hostNum);
        if (failed !== undefined && Date.now() - failed < REMOTE_FAIL_MEMORY_MS) return states.set(hostNum, undefined);
        const p = listForDisplay(hostNum, target);
        p.then(
          () => failedAt.delete(hostNum),
          () => failedAt.set(hostNum, Date.now()),
        );
        try {
          states.set(hostNum, await withTimeout(p, remoteWaitMs));
        } catch {
          states.set(hostNum, undefined);
        }
      }),
    );
    return rows.map((r) => toApi(r, states.get(r.host_id)));
  });

  app.post(
    "/api/sessions",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", pattern: NAME_PATTERN },
            folder: { type: "string", pattern: NAME_PATTERN },
            autostart: { type: "boolean" },
            resume: { type: "boolean" },
            // Vorhandenes Projekt übernehmen: gleich mit --continue starten und nie einen neuen Ordner anlegen.
            continueExisting: { type: "boolean" },
            folderMustExist: { type: "boolean" },
            hostId: { type: "string", pattern: "^(pi|[1-9][0-9]*)$" },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        name: string;
        folder?: string;
        autostart?: boolean;
        resume?: boolean;
        continueExisting?: boolean;
        folderMustExist?: boolean;
        hostId?: string;
      };
      const folder = body.folder ?? body.name;
      const hostNum = parseHostId(body.hostId)!;
      const target = targetFor(cfg, remote, hostNum);
      if (!target) return sendError(reply, 404, "hosts.notFound", "Host not found.");

      if (hostNum === LOCAL_HOST_NUM && cfg.localSessions === false) {
        return sendError(reply, 409, "sessions.localDisabled", "Claude Code sessions are turned off on this host. Add another host and create them there.");
      }
      if (hostNum !== LOCAL_HOST_NUM) {
        const problem = await remote!.requirements(hostNum);
        if (problem) return sendError(reply, 409, problem.code, problem.message, problem.params);
      }

      if (db.prepare("SELECT 1 FROM tmux_sessions WHERE host_id = ? AND name = ?").get(hostNum, body.name)) {
        return sendError(reply, 409, "sessions.nameTaken", "A Claude Code session with this name already exists.");
      }
      // Bestehende tmux-Sessions (z. B. aus den alten Diensten) nie anfassen.
      const names = await onHost(hostNum, reply, req.log, () => target.tmux.listNames());
      if (!names) return;
      if (names.has(body.name)) {
        return sendError(reply, 409, "sessions.nameRunningInTmux", "A Claude Code session with this name is already running in tmux.");
      }

      // Wer ein vorhandenes Projekt übernimmt, will nichts Neues anlegen: ein Tippfehler im Ordnernamen
      // soll nicht stillschweigend einen leeren Ordner erzeugen.
      if (body.folderMustExist) {
        const exists = await onHost(hostNum, reply, req.log, () => target.folderExists(folder));
        if (exists === undefined) return;
        if (!exists) {
          return sendError(
            reply,
            409,
            "sessions.folderMissing",
            `The folder "${folder}" does not exist, nothing was created. Check the name or untick "Adopt existing project".`,
            { folder },
          );
        }
      }

      // „Vorhandene Unterhaltung fortsetzen“: die Session gilt als schon gestartet, der erste Start nutzt --continue
      // (nur zusammen mit „Nach Reboot fortsetzen“, wie bei jedem späteren Start).
      const info = db
        .prepare(
          `INSERT INTO tmux_sessions (host_id, name, folder, autostart, resume, started_before, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          hostNum,
          body.name,
          folder,
          body.autostart === false ? 0 : 1,
          body.resume === false ? 0 : 1,
          body.continueExisting ? 1 : 0,
          Date.now(),
        );
      const row = find(Number(info.lastInsertRowid))!;

      try {
        const ok = await onHost(hostNum, reply, req.log, () => startRow(db, target, row, req.log, true).then(() => true));
        if (!ok) {
          db.prepare("DELETE FROM tmux_sessions WHERE id = ?").run(row.id);
          return;
        }
      } catch (err) {
        db.prepare("DELETE FROM tmux_sessions WHERE id = ?").run(row.id);
        if (err instanceof TmuxDuplicateError) {
          return sendError(reply, 409, "sessions.nameRunningInTmux", "A Claude Code session with this name is already running in tmux.");
        }
        req.log.error({ err }, "Session konnte nicht gestartet werden");
        return sendError(reply, 500, "sessions.startFailed", "The Claude Code session could not be started.");
      }
      return reply.code(201).send(toApi(find(row.id)!, new Set([row.name])));
    },
  );

  // Liefert die Zeile und das Ziel ihres Hosts oder beantwortet die Anfrage mit 404.
  async function withRow(
    id: number,
    reply: FastifyReply,
  ): Promise<{ row: Row; target: SessionTarget } | undefined> {
    const row = find(id);
    if (!row) {
      sendError(reply, 404, "sessions.notFound", "Claude Code session not found.");
      return undefined;
    }
    const target = targetFor(cfg, remote, row.host_id);
    if (!target) {
      sendError(reply, 404, "hosts.notFound", "Host not found.");
      return undefined;
    }
    return { row, target };
  }

  app.post("/api/sessions/:id/start", { schema: { params: idParams } }, async (req, reply) => {
    const found = await withRow((req.params as { id: number }).id, reply);
    if (!found) return;
    const { row, target } = found;
    return onHost(row.host_id, reply, req.log, async () => {
      if ((await target.tmux.listNames()).has(row.name)) {
        return sendError(reply, 409, "sessions.alreadyRunning", "The Claude Code session is already running.");
      }
      await startRow(db, target, row, req.log);
      return toApi(find(row.id)!, new Set([row.name]));
    });
  });

  app.post("/api/sessions/:id/stop", { schema: { params: idParams } }, async (req, reply) => {
    const found = await withRow((req.params as { id: number }).id, reply);
    if (!found) return;
    const { row, target } = found;
    return onHost(row.host_id, reply, req.log, async () => {
      if ((await target.tmux.listNames()).has(row.name)) await target.tmux.kill(row.name);
      return toApi(row, new Set());
    });
  });

  app.post("/api/sessions/:id/restart", { schema: { params: idParams } }, async (req, reply) => {
    const found = await withRow((req.params as { id: number }).id, reply);
    if (!found) return;
    const { row, target } = found;
    return onHost(row.host_id, reply, req.log, async () => {
      if ((await target.tmux.listNames()).has(row.name)) await target.tmux.kill(row.name);
      await startRow(db, target, row, req.log);
      return toApi(find(row.id)!, new Set([row.name]));
    });
  });

  // Anzeigename ändern (nur in der App, tmux-Name und Remote-Name bleiben). null oder leer setzt ihn zurück.
  app.patch(
    "/api/sessions/:id",
    {
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["displayName"],
          additionalProperties: false,
          properties: { displayName: { type: ["string", "null"] } },
        },
      },
    },
    async (req, reply) => {
      const row = find((req.params as { id: number }).id);
      if (!row) return sendError(reply, 404, "sessions.notFound", "Claude Code session not found.");
      const name = cleanDisplayName((req.body as { displayName: string | null }).displayName);
      if (name === undefined) {
        return sendError(reply, 400, "sessions.displayNameInvalid", `The display name is invalid (at most ${DISPLAY_NAME_MAX} characters, no control characters).`, { max: DISPLAY_NAME_MAX });
      }
      db.prepare("UPDATE tmux_sessions SET display_name = ? WHERE id = ?").run(name, row.id);
      return toApi(find(row.id)!, undefined);
    },
  );

  // Löscht die Session samt Eintrag. Der Projektordner bleibt erhalten.
  app.delete("/api/sessions/:id", { schema: { params: idParams } }, async (req, reply) => {
    const found = await withRow((req.params as { id: number }).id, reply);
    if (!found) return;
    const { row, target } = found;
    return onHost(row.host_id, reply, req.log, async () => {
      if ((await target.tmux.listNames()).has(row.name)) await target.tmux.kill(row.name);
      db.prepare("DELETE FROM tmux_sessions WHERE id = ?").run(row.id);
      return reply.code(204).send();
    });
  });
}
