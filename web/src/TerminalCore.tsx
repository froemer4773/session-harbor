import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export type ConnState = "verbinde" | "verbunden" | "getrennt";

// Tasten, die auf dem Handy-Keyboard fehlen.
const KEYS: { label: string; data: string; title: string; primary?: boolean }[] = [
  { label: "Esc", data: "\x1b", title: "Escape" },
  { label: "Tab", data: "\t", title: "Tabulator" },
  { label: "↑", data: "\x1b[A", title: "Pfeil hoch" },
  { label: "↓", data: "\x1b[B", title: "Pfeil runter" },
  { label: "←", data: "\x1b[D", title: "Pfeil links" },
  { label: "→", data: "\x1b[C", title: "Pfeil rechts" },
  { label: "↵", data: "\r", title: "Eingabe (Enter)", primary: true },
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
}: {
  path: string;
  attempt: number;
  onState: (s: ConnState) => void;
  onClosed: (code: number) => void;
  onUnauthorized: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const sendInput = useRef<(data: string) => void>(() => {});
  const ctrlRef = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  // Als Refs, damit neue Callback-Referenzen das Terminal nicht neu verbinden.
  const cb = useRef({ onState, onClosed, onUnauthorized });
  cb.current = { onState, onClosed, onUnauthorized };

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

      const connect = () => {
        if (disposed) return;
        cb.current.onState(retry === 0 ? "verbinde" : "getrennt");
        const proto = location.protocol === "https:" ? "wss" : "ws";
        ws = new WebSocket(`${proto}://${location.host}${path}?cols=${term.cols}&rows=${term.rows}`);
        ws.onopen = () => {
          retry = 0;
          cb.current.onState("verbunden");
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
          cb.current.onState("getrennt");
          timer = setTimeout(connect, Math.min(1000 * 2 ** retry, 15000));
          retry++;
        };
      };

      const dataSub = term.onData((data) => {
        // „Strg“ aus der Tastenleiste wirkt auf das nächste getippte Zeichen.
        if (ctrlRef.current && data.length === 1) {
          const code = data.toUpperCase().charCodeAt(0);
          ctrlRef.current = false;
          setCtrl(false);
          if (code >= 64 && code <= 95) return send({ type: "input", data: String.fromCharCode(code - 64) });
        }
        send({ type: "input", data });
      });

      const resize = new ResizeObserver(() => {
        fit.fit();
        send({ type: "resize", cols: term.cols, rows: term.rows });
      });
      resize.observe(el);

      connect();

      teardown = () => {
        clearTimeout(timer);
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
      <div className="keybar">
        <button
          {...keep}
          className={"key" + (ctrl ? " active" : "")}
          onClick={toggleCtrl}
          aria-pressed={ctrl}
          title="Strg für das nächste Zeichen"
        >
          {ctrl ? "Strg ●" : "Strg"}
        </button>
        {KEYS.map((k) => (
          <button
            key={k.label}
            {...keep}
            className={"key" + (k.primary ? " primary" : "")}
            onClick={() => press(k.data)}
            title={k.title}
            aria-label={k.title}
          >
            {k.label}
          </button>
        ))}
      </div>
    </>
  );
}
