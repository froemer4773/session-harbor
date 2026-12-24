import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import { bridgePty, clampSize, type PtyProcess } from "./ptyBridge.js";

// Direkter Test der Brücke mit Attrappen für Socket und Anfrage, nur für Abläufe, die sich über die App schwer zeitlich steuern lassen.

function fakeSocket() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.OPEN = 1;
  s.readyState = 1;
  s.bufferedAmount = 0;
  s.closed = undefined as number | undefined;
  s.close = (code: number) => {
    s.closed = code;
    s.readyState = 3;
  };
  s.terminate = () => {};
  s.ping = () => {};
  s.send = () => {};
  return s;
}
const req = { log: { info() {}, error() {} } } as never;
const noPty = (): Promise<PtyProcess> => Promise.reject(new Error("darf nicht starten"));

test("Schließt der Client während beforeLimit, bleibt kein Platz belegt und nichts startet", async () => {
  const socket = fakeSocket();
  const counter = { open: 0 };
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let spawned = 0;
  const run = bridgePty(socket as never, req, {
    kind: "Shell",
    ctx: {},
    size: clampSize(80, 24),
    counter,
    max: 2,
    beforeLimit: async () => {
      await gate; // z. B. Vorbereitung der SSH-Verbindung
      return undefined;
    },
    spawn: () => (spawned++, noPty()),
  });
  socket.emit("close"); // Client weg, noch bevor die Vorbereitung fertig ist
  release();
  await run;
  expect(counter.open).toBe(0);
  expect(spawned).toBe(0);
});

test("Ablehnung durch afterLimit gibt den Platz sofort frei, ohne auf das Schließen durch den Client zu warten", async () => {
  const socket = fakeSocket();
  const counter = { open: 0 };
  await bridgePty(socket as never, req, {
    kind: "Terminal",
    ctx: {},
    size: clampSize(80, 24),
    counter,
    max: 1,
    afterLimit: async () => ({ code: 4409, reason: "läuft nicht" }),
    spawn: noPty,
  });
  expect(socket.closed).toBe(4409);
  expect(counter.open).toBe(0);
});
