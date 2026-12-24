import type { FastifyRequest } from "fastify";
import type { WebSocket } from "@fastify/websocket";

// Schmale Schnittstelle zu node-pty (IPty passt direkt), damit Tests ohne echtes Terminal laufen.
export interface PtyProcess {
  onData(cb: (data: string) => void): unknown;
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(): void;
}
export type PtySize = { cols: number; rows: number };
export type SpawnPty = (file: string, args: string[], size: PtySize, opts?: { cwd?: string }) => Promise<PtyProcess>;

// Eigene Close-Codes (4000–4999 sind für Anwendungen reserviert).
export const CLOSE_BAD_MESSAGE = 4400;
export const CLOSE_REAUTH = 4401;
export const CLOSE_NOT_FOUND = 4404;
export const CLOSE_NOT_RUNNING = 4409;
export const CLOSE_SETUP_FAILED = 4410; // Vorbereitung der Verbindung fehlgeschlagen (z. B. SSH-Schlüssel), nicht wiederholen
export const CLOSE_BUSY = 4429;

const MAX_INPUT = 64 * 1024;
const HIGH_WATER = 1 << 20;
const LOW_WATER = 1 << 18;
const PING_MS = 30_000;
let sessionCheckMs = 5_000;
// Nur für Tests: kürzerer Abstand der Prüfung, ob die Sitzung noch gilt.
export const setSessionCheckMs = (ms: number) => void (sessionCheckMs = ms);

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(n)));
export const clampSize = (cols: number, rows: number): PtySize => ({
  cols: clamp(cols, 10, 500),
  rows: clamp(rows, 3, 200),
});

export type Rejection = { code: number; reason: string };
export type Gate = (ctx: Record<string, unknown>) => Promise<Rejection | undefined> | Rejection | undefined;

export interface BridgeOptions {
  // Für die Logzeilen („Terminal“, „Shell“) und deren Zusatzfelder. Die Prüfungen dürfen ctx ergänzen.
  kind: string;
  ctx: Record<string, unknown>;
  size: PtySize;
  // Gemeinsamer Zähler der offenen Verbindungen dieser Art und die Obergrenze.
  counter: { open: number };
  max: number;
  // Vor und nach der Prüfung der Obergrenze. Eine Ablehnung schließt die Verbindung mit diesem Code.
  beforeLimit?: Gate;
  afterLimit?: Gate;
  spawn: (size: PtySize) => Promise<PtyProcess>;
  // Gilt die Anmeldesitzung noch? Wird regelmäßig geprüft, danach schließt die Verbindung.
  sessionValid?: () => boolean;
}

// Verbindet einen WebSocket mit einem Pty. Protokoll: Server → Browser Rohtext; Browser → Server JSON
// {type:"input",data} oder {type:"resize",cols,rows}, alles andere schließt mit 4400.
export async function bridgePty(socket: WebSocket, req: FastifyRequest, o: BridgeOptions): Promise<void> {
  // Nachrichten sofort entgegennehmen und bis zum Start des Pty puffern,
  // sonst gehen frühe Nachrichten (z. B. die Größe) während der Prüfungen verloren.
  const pending: string[] = [];
  let term: PtyProcess | undefined;
  let counted = false;
  let closed = false;
  let paused = false;
  let alive = true;
  let heartbeat: NodeJS.Timeout | undefined;
  let sessionCheck: NodeJS.Timeout | undefined;
  const stats = { bytesOut: 0, messagesIn: 0, startedAt: Date.now() };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (counted) o.counter.open--;
    if (term) {
      req.log.info(
        { ...o.ctx, bytesOut: stats.bytesOut, messagesIn: stats.messagesIn, seconds: Math.round((Date.now() - stats.startedAt) / 1000) },
        `${o.kind} geschlossen`,
      );
    }
    clearInterval(heartbeat);
    clearInterval(sessionCheck);
    // Beendet nur den Client-Prozess; bei tmux läuft die Session weiter.
    try {
      term?.kill();
    } catch {
      /* schon beendet */
    }
  };

  // Schließt von Serverseite und räumt sofort auf, ohne auf das close-Ereignis zu warten.
  const fail = (code: number, reason: string) => {
    cleanup();
    socket.close(code, reason);
  };

  const handle = (text: string) => {
    stats.messagesIn++;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return fail(CLOSE_BAD_MESSAGE, "Ungültige Nachricht");
    }
    const m = (msg ?? {}) as { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown };
    if (m.type === "input" && typeof m.data === "string" && m.data.length <= MAX_INPUT) {
      term!.write(m.data);
    } else if (m.type === "resize" && Number.isFinite(m.cols) && Number.isFinite(m.rows)) {
      const s = clampSize(m.cols as number, m.rows as number);
      term!.resize(s.cols, s.rows);
    } else {
      fail(CLOSE_BAD_MESSAGE, "Ungültige Nachricht");
    }
  };

  socket.on("message", (raw) => {
    const text = raw.toString();
    if (term) handle(text);
    else if (pending.length < 100) pending.push(text);
  });
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  socket.on("pong", () => (alive = true));

  const before = await o.beforeLimit?.(o.ctx);
  if (before) return socket.close(before.code, before.reason);
  // Der Client kann während der Vorbereitung gegangen sein: `cleanup` ist dann schon gelaufen und würde einen jetzt
  // belegten Platz nie mehr freigeben. Zwischen dieser Prüfung und dem Belegen unten liegt kein await.
  if (closed) return;
  if (o.counter.open >= o.max) return socket.close(CLOSE_BUSY, `Zu viele offene ${o.kind === "Shell" ? "Shells" : "Terminals"}`);
  // Den Platz sofort belegen, noch vor dem Warten auf `afterLimit` (bei Terminals ein tmux-Aufruf, bei Fremdhosts ssh):
  // sonst kämen gleichzeitig aufgebaute Verbindungen alle an der Prüfung vorbei. Bei Abbruch gibt `fail` ihn gleich
  // wieder frei, ohne auf das Schließen des Sockets durch den Client zu warten.
  o.counter.open++;
  counted = true;
  const after = await o.afterLimit?.(o.ctx);
  if (after) return fail(after.code, after.reason);
  if (closed) return;

  let started: PtyProcess;
  try {
    started = await o.spawn(o.size);
  } catch (err) {
    req.log.error({ err }, `${o.kind} konnte nicht gestartet werden`);
    return fail(1011, `${o.kind} konnte nicht gestartet werden`);
  }
  if (closed) {
    // Verbindung war während des Starts schon weg.
    started.kill();
    return;
  }
  term = started;
  req.log.info({ ...o.ctx, cols: o.size.cols, rows: o.size.rows }, `${o.kind} geöffnet`);

  term.onData((data) => {
    if (stats.bytesOut === 0) req.log.info({ ...o.ctx, bytes: data.length }, `${o.kind}: erste Ausgabe`);
    stats.bytesOut += data.length;
    if (socket.readyState !== socket.OPEN) return;
    socket.send(data, () => {
      if (paused && socket.bufferedAmount < LOW_WATER) {
        paused = false;
        term?.resume();
      }
    });
    if (!paused && socket.bufferedAmount > HIGH_WATER) {
      paused = true;
      term?.pause();
    }
  });
  term.onExit((e) => {
    req.log.info({ ...o.ctx, exitCode: e.exitCode, signal: e.signal }, `${o.kind}: Prozess beendet`);
    cleanup();
    if (socket.readyState === socket.OPEN) socket.close(1000, `${o.kind} beendet`);
  });

  heartbeat = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    socket.ping();
  }, PING_MS);

  if (o.sessionValid) {
    sessionCheck = setInterval(() => {
      if (!o.sessionValid!()) {
        req.log.info({ ...o.ctx }, `${o.kind}: Sitzung beendet, Verbindung wird geschlossen`);
        fail(CLOSE_REAUTH, "Sitzung beendet");
      }
    }, sessionCheckMs);
  }

  for (const text of pending.splice(0)) handle(text);
}
