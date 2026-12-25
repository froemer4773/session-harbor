import { execFile, spawn as spawnProcess } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { shq, spawnWithIdleLimit, type RunResult, type SshProc } from "./ssh.js";
import { JOB_LABEL, MANAGED_LABEL, TEMPLATE_LABEL } from "./dockerRun.js";
import { isImageName } from "./dockerTemplates.js";

// Schnittstelle zu Docker, unabhängig vom Transport. `DockerLow` führt `docker ARGUMENTE` aus (lokal per execFile,
// auf Fremdhosts per ssh mit shq-gesicherten Argumenten, nie über eine Shell mit zusammengesetzten Zeichenketten).
// `makeDockerDriver` baut daraus die Operationen der App. In Tests ersetzen `FakeDockerLow`/`FakeDocker` alles.

export interface DockerLow {
  /** Führt `docker ARGS` aus; `input` kommt über stdin (nie in die Argumente). */
  run(args: string[], opts: { input?: string; timeout: number }): Promise<RunResult>;
  /**
   * Startet `docker ARGS` mit Strömen. `timeout`: Leerlauf in ms. Mit `mergeStderr` liegt stderr im selben Strom wie
   * stdout (Fortschritt von BuildKit steht auf stderr), `SshProc.stderr` ist dann leer.
   */
  spawn(args: string[], opts: { timeout: number; mergeStderr?: boolean }): SshProc;
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: { container: number; host?: number; proto: string; bind?: string }[];
  managed: boolean;
  templateId?: string;
  /** Nur von der Attrappe gesetzt; die Liste von docker liefert es nicht (nur `inspect`). */
  jobId?: string;
}

export type DockerErrorCode = "docker.unreachable" | "docker.failed" | "docker.timeout";

/** `message` ist nur fürs Log (erste Zeile von stderr, höchstens 200 Zeichen), nie für den Browser; der sieht `code`. */
export class DockerError extends Error {
  constructor(readonly code: DockerErrorCode, message: string) {
    super(message);
    this.name = "DockerError";
  }
}

export interface DockerDriver {
  list(): Promise<DockerContainer[]>;
  /** Nur Container (kein Image, kein Volume); `id` ist die volle ID, auf der die Aktionen laufen sollen. */
  inspect(id: string): Promise<{ id: string; managed: boolean; templateId?: string; jobId?: string; image: string } | undefined>;
  nameTaken(name: string): Promise<boolean>;
  /** Lädt ein Image; eigener Schritt, weil der Download innerhalb von `docker run` dessen Zeitlimit sprengen würde. */
  pull(image: string, onLine: (line: string) => void): Promise<void>;
  build(tag: string, dockerfile: string, onLine: (line: string) => void): Promise<void>;
  /** `args` beginnen mit `run` (siehe `buildRunArgs`); Rückgabe: die Container-ID. */
  run(args: string[]): Promise<string>;
  hostPorts(id: string): Promise<Map<number, number>>;
  exec(id: string, argv: string[], opts?: { input?: string; user?: string }): Promise<void>;
  stop(id: string): Promise<void>;
  restart(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Falsch, wenn Docker das Löschen ablehnt (z. B. Image in Benutzung); wirft nur bei Transportfehlern. */
  removeImage(tag: string): Promise<boolean>;
}

const TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 15 * 60_000;
const MAX_NAME = 200;

export const isContainerId = (s: string) => /^[0-9a-f]{12,64}$/.test(s);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/;
const TAG_RE = /^[a-z0-9][a-z0-9._/:-]{0,127}$/;
const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

// `docker ps --format` expandiert `\t` selbst (hier stehen die zwei Zeichen Backslash und t), `docker inspect --format`
// NICHT: dort trennt die Go-Vorlage `{{"\t"}}` die Felder (in der Vorlage steht dann ein Anführungszeichen-Literal mit Tabulator).
export const LIST_FORMAT =
  `{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Label "${MANAGED_LABEL}"}}\\t{{.Label "${TEMPLATE_LABEL}"}}`;
export const INSPECT_FORMAT =
  `{{.Id}}{{"\\t"}}{{index .Config.Labels "${MANAGED_LABEL}"}}{{"\\t"}}{{index .Config.Labels "${TEMPLATE_LABEL}"}}{{"\\t"}}{{index .Config.Labels "${JOB_LABEL}"}}{{"\\t"}}{{.Config.Image}}`;

const firstLine = (s: string) => (s.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, MAX_NAME);

function errorFor(what: string, r: { stderr: string; code: number | null }): DockerError {
  const detail = firstLine(r.stderr);
  if (r.code === null) return new DockerError("docker.timeout", detail || `${what}: timeout`);
  if (r.code === 255) return new DockerError("docker.unreachable", detail || `${what}: unreachable`);
  return new DockerError("docker.failed", detail || `${what}: exit code ${r.code}`);
}

// ---------------------------------------------------------------------------------------------
// Ausgabe lesen (rein, ohne verschachtelte Wiederholungen, damit nichts ins Laufzeitchaos gerät)

const PORT_ENTRY_MAX = 100;
/** Ein Bereich wird höchstens in so viele einzelne Zuordnungen aufgelöst (und die Liste nie länger). */
const RANGE_MAX = 100;
const PORT_TOTAL_MAX = 200;

/** Liest die Spalte `{{.Ports}}`: `0.0.0.0:32768->22/tcp, :::32768->22/tcp, 3100/tcp`. Bereiche werden ignoriert. */
export function parsePortLine(text: string): DockerContainer["ports"] {
  const out: DockerContainer["ports"] = [];
  const entries = text.length > 4000 ? [] : text.split(",");
  const add = (container: number, proto: string, host?: number, bind?: string) => {
    if (out.length >= PORT_TOTAL_MAX) return;
    if (host === undefined) {
      if (!out.some((p) => p.container === container && p.proto === proto && p.host === undefined)) out.push({ container, proto });
      return;
    }
    const existing = out.find((p) => p.container === container && p.proto === proto && p.host === host);
    if (existing) {
      // Dieselbe Abbildung auf IPv4 und IPv6: die IPv4-Zeile bleibt.
      if (existing.bind?.includes(":") && !bind?.includes(":")) existing.bind = bind || undefined;
      return;
    }
    out.push({ container, host, proto, bind: bind || undefined });
  };
  for (const raw of entries.slice(0, PORT_ENTRY_MAX)) {
    const entry = raw.trim();
    const arrow = entry.indexOf("->");
    const right = arrow < 0 ? entry : entry.slice(arrow + 2);
    const m = /^(\d{1,5})(?:-(\d{1,5}))?\/([a-z]{1,10})$/.exec(right);
    if (!m) continue;
    const c1 = Number(m[1]);
    const c2 = m[2] === undefined ? c1 : Number(m[2]);
    const proto = m[3]!;
    if (c1 < 1 || c2 > 65535 || c2 < c1 || c2 - c1 >= RANGE_MAX) continue;
    if (arrow < 0) {
      for (let i = 0; i <= c2 - c1; i++) add(c1 + i, proto);
      continue;
    }
    const left = entry.slice(0, arrow);
    const colon = left.lastIndexOf(":");
    if (colon < 0) continue;
    const hm = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(left.slice(colon + 1));
    if (!hm) continue;
    const h1 = Number(hm[1]);
    const h2 = hm[2] === undefined ? h1 : Number(hm[2]);
    // Nur gleich lange Bereiche lassen sich eindeutig zuordnen.
    if (h1 < 1 || h2 > 65535 || h2 - h1 !== c2 - c1) continue;
    let bind = left.slice(0, colon);
    if (bind.startsWith("[") && bind.endsWith("]")) bind = bind.slice(1, -1);
    for (let i = 0; i <= c2 - c1; i++) add(c1 + i, proto, h1 + i, bind);
  }
  return out;
}

/** Liest die Ausgabe von `docker ps` (Format `LIST_FORMAT`, tabulatorgetrennt). Zeilen mit falscher Form entfallen. */
export function parsePs(stdout: string): DockerContainer[] {
  const out: DockerContainer[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const f = line.replace(/\r$/, "").split("\t");
    if (f.length !== 8) continue;
    const [id, name, image, state, status, ports, managed, template] = f as [string, string, string, string, string, string, string, string];
    if (!isContainerId(id)) continue;
    const c: DockerContainer = {
      id,
      name: name.slice(0, MAX_NAME),
      image: image.slice(0, MAX_NAME),
      state: state.slice(0, 40),
      status: status.slice(0, MAX_NAME),
      ports: parsePortLine(ports),
      managed: managed === "true",
    };
    if (c.managed && template) c.templateId = template.slice(0, 64);
    out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Transporte

/**
 * Wie `spawnWithIdleLimit`, aber stdout und stderr fließen in einen Strom (kein Shell-`2>&1`). Jeder Fluss setzt die
 * Leerlaufuhr zurück; läuft sie ab, wird der Prozess beendet (Exit-Code null).
 */
function spawnMerged(bin: string, args: string[], timeout: number, env: NodeJS.ProcessEnv): SshProc {
  const child = spawnProcess(bin, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  const out = new PassThrough();
  let timer: NodeJS.Timeout | undefined;
  let finished = false;
  const kill = () => {
    finished = true;
    clearTimeout(timer);
    child.kill();
    out.end();
  };
  const touch = () => {
    clearTimeout(timer);
    // Nach dem Prozessende darf nachlaufende Ausgabe keine neue Uhr mehr starten.
    if (!finished) timer = setTimeout(kill, timeout);
  };
  touch();
  let open = 2;
  const part = () => {
    if (--open === 0) out.end();
  };
  for (const s of [child.stdout, child.stderr]) {
    s.on("data", touch);
    s.on("error", () => {});
    s.pipe(out, { end: false });
    s.once("end", part);
    s.once("error", part);
  }
  child.stdin.on("error", () => {});
  const stdin = new Writable({
    write(chunk, _e, cb) {
      touch();
      child.stdin.write(chunk, (err) => cb(err ?? undefined));
    },
    final(cb) {
      child.stdin.end(() => cb());
    },
  });
  stdin.on("error", () => {});
  const exit = new Promise<number | null>((resolve) => {
    child.once("error", () => {
      finished = true;
      clearTimeout(timer);
      out.end();
      resolve(255); // docker nicht startbar
    });
    child.once("exit", (code) => {
      finished = true;
      clearTimeout(timer);
      resolve(code);
    });
  });
  return { stdin, stdout: out, stderr: Promise.resolve(""), exit, kill };
}

/** Lokales Docker: `execFile`, nie eine Shell. */
export function localDockerLow(bin: string): DockerLow {
  const env = (): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { PATH: process.env.PATH, LC_ALL: "C" };
    for (const k of ["HOME", "DOCKER_HOST", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]) if (process.env[k]) e[k] = process.env[k];
    return e;
  };
  return {
    run: (args, opts) =>
      new Promise((resolve) => {
        const child = execFile(bin, args, { timeout: opts.timeout, env: env(), maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
          const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
          if (e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            // Zu viel Ausgabe ist ein Fehler der Anfrage, kein Zeitlimit.
            resolve({ stdout: "", stderr: "output too large", code: 1 });
            return;
          }
          const code = !e ? 0 : e.killed ? null : typeof e.code === "number" ? e.code : 255;
          resolve({ stdout: String(stdout), stderr: String(stderr), code });
        });
        child.stdin?.on("error", () => {}); // Prozess früh beendet (EPIPE): das Ergebnis kommt über den Callback
        child.stdin?.end(opts.input ?? "");
      }),
    spawn: (args, opts) =>
      opts.mergeStderr ? spawnMerged(bin, args, opts.timeout, env()) : spawnWithIdleLimit(bin, args, { timeout: opts.timeout, env: env() }),
  };
}

/** Docker auf einem Fremdhost: der Befehl ist `docker ` plus jedes Argument in einfachen Anführungszeichen. */
export function sshDockerLow(
  exec: (command: string, input?: string, timeout?: number) => Promise<RunResult>,
  spawn: (command: string, timeout: number) => SshProc,
): DockerLow {
  const command = (args: string[]) => `docker ${args.map(shq).join(" ")}`;
  return {
    run: (args, opts) => exec(command(args), opts.input, opts.timeout),
    // Mit mergeStderr hängt `2>&1` hinter den gesicherten Argumenten (die Argumente selbst bleiben unverändert).
    spawn: (args, opts) => spawn(opts.mergeStderr ? `${command(args)} 2>&1` : command(args), opts.timeout),
  };
}

// ---------------------------------------------------------------------------------------------

function readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve) => {
    let buf = "";
    const emit = (l: string) => {
      if (l) onLine(l.slice(0, 2000));
    };
    stream.on("data", (c: Buffer | string) => {
      buf += c.toString();
      let i: number;
      // Auch ein einzelnes \r beendet eine Zeile (Fortschrittsanzeigen überschreiben sich damit).
      while ((i = buf.search(/[\r\n]/)) >= 0) {
        emit(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
      if (buf.length > 4000) {
        emit(buf);
        buf = "";
      }
    });
    const done = () => {
      emit(buf);
      buf = "";
      resolve();
    };
    stream.once("end", done);
    stream.once("close", done);
    stream.once("error", done);
  });
}

export function makeDockerDriver(low: DockerLow): DockerDriver {
  const run = async (what: string, args: string[], opts: { input?: string; timeout?: number } = {}) => {
    const r = await low.run(args, { input: opts.input, timeout: opts.timeout ?? TIMEOUT_MS });
    if (r.code !== 0) throw errorFor(what, r);
    return r;
  };
  const needTag = (tag: string) => {
    if (!TAG_RE.test(tag)) throw new DockerError("docker.failed", "invalid image tag");
  };
  const needId = (id: string) => {
    if (!isContainerId(id)) throw new DockerError("docker.failed", "invalid container id");
  };

  // Lange Befehle (build, pull) mit Ausgabe, die Zeile für Zeile schon während des Laufs ankommt.
  const stream = async (what: string, args: string[], input: string, onLine: (line: string) => void) => {
    const proc = low.spawn(args, { timeout: BUILD_TIMEOUT_MS, mergeStderr: true });
    // Zusätzlich zur Leerlauffrist des Transports gilt eine absolute Höchstdauer: Dauernde Ausgabe hält den Prozess nicht ewig am Leben.
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, BUILD_TIMEOUT_MS);
    let last = "";
    const lines = readLines(proc.stdout, (l) => {
      last = l;
      try {
        onLine(l);
      } catch {
        /* Anzeige darf den Befehl nicht abbrechen */
      }
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(input);
    let code: number | null;
    try {
      [code] = await Promise.all([proc.exit, lines]);
    } finally {
      clearTimeout(deadline);
    }
    if (timedOut) throw new DockerError("docker.timeout", `${what}: time limit exceeded`);
    // stderr ist mit stdout zusammengelegt: bei Misserfolg ist die letzte Ausgabezeile die Meldung (nur fürs Log).
    if (code !== 0) throw errorFor(what, { stderr: last, code });
  };

  return {
    async list() {
      const r = await run("list", ["ps", "-a", "--no-trunc", "--format", LIST_FORMAT]);
      return parsePs(r.stdout);
    },
    async inspect(id) {
      needId(id);
      const r = await low.run(["inspect", "--type", "container", "--format", INSPECT_FORMAT, id], { timeout: TIMEOUT_MS });
      if (r.code === 1 && /no such/i.test(r.stderr)) return undefined;
      if (r.code !== 0) throw errorFor("inspect", r);
      const f = r.stdout.replace(/\r?\n$/, "").split("\t");
      const [fullId, marker, template, job, image] = f as [string, string, string, string, string];
      if (f.length !== 5 || !isContainerId(fullId)) throw new DockerError("docker.failed", "unexpected inspect output");
      const managed = marker === "true";
      return { id: fullId, managed, ...(managed && template ? { templateId: template.slice(0, 64) } : {}), ...(managed && job ? { jobId: job.slice(0, 64) } : {}), image: image.slice(0, MAX_NAME) };
    },
    async nameTaken(name) {
      if (!NAME_RE.test(name)) throw new DockerError("docker.failed", "invalid container name");
      const r = await run("nameTaken", ["ps", "-a", "--filter", `name=^/${name.replace(/\./g, "\\.")}$`, "--format", "{{.ID}}"]);
      return r.stdout.trim().length > 0;
    },
    async build(tag, dockerfile, onLine) {
      needTag(tag);
      await stream("build", ["build", "-t", tag, "-"], dockerfile, onLine);
    },
    async pull(image, onLine) {
      if (!isImageName(image)) throw new DockerError("docker.failed", "invalid image name");
      await stream("pull", ["pull", image], "", onLine);
    },
    async run(args) {
      const r = await run("run", args);
      const id = firstLine(r.stdout);
      if (!isContainerId(id)) throw new DockerError("docker.failed", "docker run returned no container id");
      return id;
    },
    async hostPorts(id) {
      needId(id);
      const r = await run("hostPorts", ["port", id]);
      const map = new Map<number, number>();
      for (const line of r.stdout.split("\n").slice(0, 200)) {
        const m = /^(\d{1,5})\/[a-z]{1,10} -> (.{1,60}):(\d{1,5})$/.exec(line.trim());
        if (m && !map.has(Number(m[1]))) map.set(Number(m[1]), Number(m[3]));
      }
      return map;
    },
    async exec(id, argv, opts = {}) {
      needId(id);
      if (opts.user !== undefined && !USER_RE.test(opts.user)) throw new DockerError("docker.failed", "invalid user");
      await run("exec", ["exec", "-i", ...(opts.user ? ["-u", opts.user] : []), id, ...argv], { input: opts.input });
    },
    async stop(id) {
      needId(id);
      await run("stop", ["stop", id]);
    },
    async restart(id) {
      needId(id);
      await run("restart", ["restart", id]);
    },
    async remove(id) {
      needId(id);
      await run("remove", ["rm", "-f", id]);
    },
    async removeImage(tag) {
      needTag(tag);
      const r = await low.run(["rmi", tag], { timeout: TIMEOUT_MS });
      if (r.code === 0) return true;
      if (r.code === 255 || r.code === null) throw errorFor("removeImage", r);
      // Nur eine Ablehnung wegen Benutzung oder fehlendem Image ist „falsch“, alles andere ein Fehler.
      if (r.code === 1 && /in use|must be forced|conflict|no such image/i.test(r.stderr)) return false;
      throw errorFor("removeImage", r);
    },
  };
}
