import { buildApp } from "./app.js";
import path from "node:path";
import { claudeBin, claudeConfigFile, dataDir, dbFile, projectsDir } from "./config.js";
import { insecureHttp } from "./auth.js";
import { proxyWarning } from "./address.js";
import { openDb } from "./db.js";
import { realTmux } from "./tmux.js";
import { autostartAll } from "./tmuxSessions.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3100);

const db = openDb(dbFile());
const sessions = {
  tmux: realTmux,
  projectsDir: projectsDir(),
  claudeBin: claudeBin(),
  claudeConfigFile: claudeConfigFile(),
  localSessions: process.env.LOCAL_SESSIONS !== "0",
};

const app = await buildApp({ db, sessions, setupCodeFile: path.join(dataDir(), "setup-code") });
await app.listen({ host, port });
if (insecureHttp()) {
  app.log.warn("INSECURE_HTTP=1: Anmeldung und Sitzungen laufen ohne HTTPS (Cookie ohne Secure). Nur im vertrauten Heimnetz verwenden, nie aus dem Internet erreichbar machen.");
}
const warning = proxyWarning({ TRUSTED_PROXIES: process.env.TRUSTED_PROXIES, HOST: process.env.HOST });
if (warning) app.log.warn(warning);
await autostartAll(db, app.localConfig, app.log, app.remoteSupport);
