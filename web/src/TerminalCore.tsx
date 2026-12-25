import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Key } from "./i18n";
import { useT } from "./LanguageContext";
import { ClipboardSheet } from "./ClipboardSheet";
import { BufferLine, joinWrapped, takeSteps, wheelSequence } from "./terminalGestures";

export type PasteFn = (text: string, send: boolean) => void;

export type ConnState = "connecting" | "connected" | "disconnected";

// Tasten, die auf dem Handy-Keyboard fehlen. Der Titel ist ein Wörterbuchschlüssel und wird erst beim Rendern übersetzt.
const KEYS: { label: string; data: string; titleKey: Key; primary?: boolean }[] = [
  { label: "Esc", data: "\x1b", titleKey: "terminalCore.escape" },
  { label: "Tab", data: "\t", titleKey: "terminalCore.tab" },
  { label: "↑", data: "\x1b[A", titleKey: "terminalCore.up" },
  { label: "↓", data: "\x1b[B", titleKey: "terminalCore.down" },
  { label: "←", data: "\x1b[D", titleKey: "terminalCore.left" },
  { label: "→", data: "\x1b[C", titleKey: "terminalCore.right" },
  { label: "↵", data: "\r", titleKey: "terminalCore.enter", primary: true },
];

const FONT = '"JetBrains Mono", ui-monospace, monospace';

// Anwendungs-Close-Codes (4400–4499) und 1000 beenden die Verbindung endgültig, alles andere wird wiederholt.
const isFinal = (code: number) => code === 1000 || (code >= 4400 && code < 4500);

// xterm.js mit WebSocket (Wiederverbinden mit Backoff) und Tastenleiste. Gemeinsam für tmux-Terminals und Host-Shell.
// Ein neues `attempt` oder ein anderer `path` verbindet neu.
export function TerminalCore({
  path,
  attempt,
  onState,
  onClosed,
  onUnauthorized,
  registerPaste,
}: {
  path: string;
  attempt: number;
  onState: (s: ConnState) => void;
  onClosed: (code: number) => void;
  onUnauthorized: () => void;
  /** Meldet eine Funktion an, die Text ins Terminal einfügt (optional mit Enter); beim Abbau `null`. */
  registerPaste?: (fn: PasteFn | null) => void;
}) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const sendInput = useRef<(data: string) => void>(() => {});
  const ctrlRef = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const [sheet, setSheet] = useState<{ mode: "copy" | "paste"; text: string } | null>(null);
  // Als Refs, damit neue Callback-Referenzen das Terminal nicht neu verbinden.
  const cb = useRef({ onState, onClosed, onUnauthorized, registerPaste });
  cb.current = { onState, onClosed, onUnauthorized, registerPaste };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let teardown = () => {};

    const setup = () => {
      const term = new Terminal({
        cursorBlink: true,
        fontSize: 14,
        fontFamily: FONT,
        scrollback: 5000,
        theme: { background: "#0b0b0b", foreground: "#ebe9e6", cursor: "#d4f23a" },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      fit.fit();
      termRef.current = term;

      let ws: WebSocket | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let retry = 0;

      const send = (msg: object) => {
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      };
      sendInput.current = (data) => send({ type: "input", data });
      // Einfügen als Block (Bracketed Paste, wenn die Anwendung es anfordert); Enter erst danach.
      cb.current.registerPaste?.((text, enter) => {
        term.paste(text);
        if (enter) send({ type: "input", data: "\r" });
        term.focus();
      });

      const connect = () => {
        if (disposed) return;
        cb.current.onState(retry === 0 ? "connecting" : "disconnected");
        const proto = location.protocol === "https:" ? "wss" : "ws";
        ws = new WebSocket(`${proto}://${location.host}${path}?cols=${term.cols}&rows=${term.rows}`);
        ws.onopen = () => {
          retry = 0;
          cb.current.onState("connected");
          fit.fit();
          send({ type: "resize", cols: term.cols, rows: term.rows });
          term.focus();
        };
        ws.onmessage = (e) => {
          if (typeof e.data === "string") term.write(e.data);
        };
        ws.onclose = async (ev) => {
          if (disposed) return;
          if (isFinal(ev.code)) return cb.current.onClosed(ev.code);
          // Abbruch oder abgelehnter Verbindungsaufbau: war es die Anmeldung?
          try {
            const me = await fetch("/api/auth/me");
            if (me.status === 401) return cb.current.onUnauthorized();
          } catch {
            /* Netz weg: weiter versuchen */
          }
          if (disposed) return;
          cb.current.onState("disconnected");
          timer = setTimeout(connect, Math.min(1000 * 2 ** retry, 15000));
          retry++;
        };
      };

      const dataSub = term.onData((data) => {
        // „Strg“ (Ctrl) aus der Tastenleiste wirkt auf das nächste getippte Zeichen.
        if (ctrlRef.current && data.length === 1) {
          const code = data.toUpperCase().charCodeAt(0);
          ctrlRef.current = false;
          setCtrl(false);
          if (code >= 64 && code <= 95) return send({ type: "input", data: String.fromCharCode(code - 64) });
        }
        send({ type: "input", data });
      });

      // Wischen: Sobald tmux die Maus anfordert (mouse on), wird ein senkrechter Wisch zu Mausrad-Ereignissen.
      // Ohne Mausmodus (Shell) scrollt xterm.js seinen Verlauf selbst.
      let touchY: number | null = null;
      let touchRest = 0;
      const mouseOn = () => term.modes.mouseTrackingMode !== "none";
      const onTouchStart = (e: TouchEvent) => {
        touchY = e.touches.length === 1 ? e.touches[0]!.clientY : null;
        touchRest = 0;
      };
      const onTouchMove = (e: TouchEvent) => {
        if (touchY === null || e.touches.length !== 1 || !mouseOn()) return;
        const y = e.touches[0]!.clientY;
        const lineH = el.clientHeight / term.rows;
        const r = takeSteps(touchRest, y - touchY, lineH);
        touchY = y;
        touchRest = r.rest;
        e.preventDefault();
        const col = Math.ceil(term.cols / 2);
        const row = Math.ceil(term.rows / 2);
        for (let i = 0; i < Math.abs(r.steps); i++) send({ type: "input", data: wheelSequence(r.steps > 0 ? "up" : "down", col, row) });
      };
      const onTouchEnd = () => {
        touchY = null;
      };
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      el.addEventListener("touchmove", onTouchMove, { passive: false });
      el.addEventListener("touchend", onTouchEnd, { passive: true });
      el.addEventListener("touchcancel", onTouchEnd, { passive: true });

      const resize = new ResizeObserver(() => {
        fit.fit();
        send({ type: "resize", cols: term.cols, rows: term.rows });
      });
      resize.observe(el);

      connect();

      teardown = () => {
        clearTimeout(timer);
        cb.current.registerPaste?.(null);
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("touchcancel", onTouchEnd);
        resize.disconnect();
        dataSub.dispose();
        ws?.close();
        term.dispose();
        termRef.current = null;
        sendInput.current = () => {};
      };
    };

    // Erst starten, wenn die Terminalschrift geladen ist: xterm.js misst die Zeichenbreite beim Öffnen.
    // Schlägt das Laden fehl, läuft das Terminal mit der Ersatzschrift.
    void Promise.resolve(document.fonts?.load(`14px ${FONT}`))
      .catch(() => undefined)
      .then(() => {
        if (!disposed) setup();
      });

    return () => {
      disposed = true;
      teardown();
    };
  }, [path, attempt]);

  function press(data: string) {
    sendInput.current(data);
    termRef.current?.focus();
  }

  // Text des xterm-Puffers mit wieder zusammengesetzten Umbrüchen (lange Schlüssel und Adressen bleiben am Stück).
  function openCopy() {
    const term = termRef.current;
    if (!term) return;
    const buf = term.buffer.active;
    const lines: BufferLine[] = [];
    for (let i = 0; i < buf.length; i++) {
      const l = buf.getLine(i);
      if (l) lines.push({ text: l.translateToString(false), wrapped: l.isWrapped });
    }
    setSheet({ mode: "copy", text: joinWrapped(lines) });
  }

  function toggleCtrl() {
    ctrlRef.current = !ctrlRef.current;
    setCtrl(ctrlRef.current);
    termRef.current?.focus();
  }

  // Tasten sollen den Fokus nicht vom Terminal nehmen, sonst klappt auf dem Handy die Tastatur zu.
  const keep = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };

  return (
    <>
      <div className="term-host" ref={host} />
      {sheet && (
        <ClipboardSheet
          mode={sheet.mode}
          text={sheet.text}
          onSend={(text) => termRef.current?.paste(text)}
          onClose={() => {
            setSheet(null);
            termRef.current?.focus();
          }}
        />
      )}
      <div className="keybar">
        <button
          {...keep}
          className={"key key-text" + (ctrl ? " active" : "")}
          onClick={toggleCtrl}
          aria-pressed={ctrl}
          title={t("terminalCore.ctrlTitle")}
        >
          {ctrl ? t("terminalCore.ctrlOn") : t("terminalCore.ctrl")}
        </button>
        {KEYS.map((k) => (
          <button
            key={k.label}
            {...keep}
            className={"key" + (/\p{L}/u.test(k.label) ? " key-text" : "") + (k.primary ? " primary" : "")}
            onClick={() => press(k.data)}
            title={t(k.titleKey)}
            aria-label={t(k.titleKey)}
          >
            {k.label}
          </button>
        ))}
        <button className="key key-wide" onClick={() => setSheet({ mode: "paste", text: "" })} title={t("terminalCore.pasteTitle")}>
          {t("terminalCore.paste")}
        </button>
        <button className="key key-wide" onClick={openCopy} title={t("terminalCore.copyTitle")}>
          {t("terminalCore.copy")}
        </button>
      </div>
    </>
  );
}
