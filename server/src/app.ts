import { readVersionInfo } from "./versionInfo.js";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerAuth } from "./auth.js";
import { cspMode, registerSecurityHeaders } from "./securityHeaders.js";
import { registerBackup } from "./backup.js";
import { registerPalette } from "./palette.js";
import { realHostDeps, registerHost, type HostDeps } from "./host.js";
import { LOCAL_HOST_NUM, localTarget, type RemoteSupport, type TargetResolver } from "./sessionTargets.js";
import { registerTmuxSessions, type SessionConfig } from "./tmuxSessions.js";
import { dataDir, maxUploadBytes } from "./config.js";
import { registerFiles } from "./filesRoutes.js";
import { registerDocker } from "./docker.js";
import type { DockerDriver } from "./dockerDriver.js";
import { registerHosts } from "./hosts.js";
import { liveLocalConfig } from "./localHost.js";
import { realSshDeps, type SshDeps } from "./ssh.js";
import { registerShell, type ShellCommand } from "./shell.js";
import { realSpawnPty, registerTerminal, type SpawnPty } from "./terminal.js";

declare module "fastify" {
  interface FastifyInstance {
    /** Zugriff auf Fremdhosts für Sessions (auch für den Autostart in index.ts). */
    remoteSupport: RemoteSupport;
    /** Konfiguration der Sessions auf diesem Host mit den Einstellungen aus der Datenbank (für den Autostart in index.ts). */
    localConfig: SessionConfig;
  }
}

export async function buildApp(opts: {
  db: DatabaseSync;
  sessions: SessionConfig;
  spawnPty?: SpawnPty;
  maxTerminals?: number;
  maxShells?: number;
  /** Obergrenze je hochgeladener Datei (Vorgabe: MAX_UPLOAD_BYTES). */
  maxUploadBytes?: number;
  shell?: ShellCommand;
  host?: HostDeps;
  ssh?: SshDeps;
  /** Tests: ersetzt den Docker-Zugang aller Hosts (0 = dieser Pi; undefined = Host unbekannt), Docker gilt dann als nutzbar. */
  docker?: (hostNum: number) => DockerDriver | undefined;
  // Datei für den Einrichtungscode der Ersteinrichtung im Browser (ohne Angabe nur im Speicher).
  setupCodeFile?: string;
  /** CSP-Modus (Vorgabe: Umgebungsvariable CSP_MODE): enforce | report-only | off. */
  cspMode?: string;
}): Promise<FastifyInstance> {
  // Die App steht hinter einem Reverse Proxy; req.ip kommt aus X-Forwarded-For, aber nur, wenn die Verbindung von einer
  // vertrauten Adresse kommt (Vorgabe: lokales Netz). TRUSTED_PROXIES: Liste von Adressen/Netzen, „none“ = nie vertrauen.
  const proxies = process.env.TRUSTED_PROXIES?.trim();
  const trustProxy = proxies === "none" ? false : proxies ? proxies.split(",").map((x) => x.trim()).filter(Boolean) : ["loopback", "linklocal", "uniquelocal"];
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy });
  registerSecurityHeaders(app, cspMode(opts.cspMode ?? process.env.CSP_MODE));

  await registerAuth(app, opts.db, { setupCodeFile: opts.setupCodeFile });
  // Begrenzt die Nachrichtengröße (Eingaben und Größenänderungen sind klein).
  await app.register(fastifyWebsocket, { options: { maxPayload: 128 * 1024 } });

  // Projektordner und Claude-Pfad dieses Hosts lassen sich in der App ändern: überall die „lebende“ Konfiguration nutzen.
  const sessions = liveLocalConfig(opts.db, opts.sessions);
  app.decorate("localConfig", sessions);
  const hostDeps = opts.host ?? realHostDeps(sessions);
  registerHost(app, hostDeps);
  const hosts = registerHosts(app, opts.db, {
    ssh: opts.ssh ?? realSshDeps(path.join(dataDir(), "ssh")),
    local: hostDeps,
    sessions,
    defaults: opts.sessions,
  });
  app.decorate("remoteSupport", hosts);

  registerTmuxSessions(app, opts.db, sessions, hosts);
  registerBackup(app, opts.db, sessions, hosts);
  registerPalette(app, opts.db);
  registerDocker(app, opts.db, {
    resolve: opts.docker ?? hosts.resolveDocker,
    problem: opts.docker ? async () => undefined : hosts.dockerProblem,
    publicKey: hosts.publicKey,
    onHostChanged: hosts.onHostChanged,
  });
  const resolve: TargetResolver = (hostNum) =>
    hostNum === LOCAL_HOST_NUM ? localTarget(sessions) : hosts.resolve(hostNum);
  registerTerminal(app, opts.db, {
    resolve,
    spawnPty: opts.spawnPty ?? realSpawnPty,
    maxTerminals: opts.maxTerminals,
  });
  registerFiles(app, opts.db, { resolve, maxUploadBytes: opts.maxUploadBytes ?? maxUploadBytes() });

  registerShell(app, {
    spawnPty: opts.spawnPty ?? realSpawnPty,
    maxShells: opts.maxShells,
    command: opts.shell,
    resolveRemote: hosts.resolveShell,
  });

  app.get("/api/health", async () => ({ status: "ok" }));

  // Version der laufenden App (hinter der Anmeldung). Das Frontend vergleicht den Commit mit seinem eigenen.
  const version = readVersionInfo(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."));
  app.get("/api/version", async () => version);

  // Gebautes Frontend ausliefern, falls vorhanden (web/dist).
  const webDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../web/dist",
  );
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
  }

  return app;
}
