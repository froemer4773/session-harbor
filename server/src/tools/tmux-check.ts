// Prüft den echten tmux-Treiber auf dem Pi mit einer Wegwerf-Session (kein claude nötig).
// Aufruf: npm run tmux-check -w server
import assert from "node:assert/strict";
import { realTmux, TmuxDuplicateError } from "../tmux.js";

const name = `tmuxcheck-${process.pid}`;
const argv = ["sh", "-c", "echo $0 $1; sleep 60", "--remote-control", name];

assert.ok(!(await realTmux.listNames()).has(name), "Name schon belegt");
await realTmux.start(name, process.cwd(), argv);
try {
  assert.ok((await realTmux.listNames()).has(name), "Session fehlt nach dem Start");
  console.log("OK: start und listNames");

  await assert.rejects(realTmux.start(name, process.cwd(), argv), TmuxDuplicateError);
  console.log("OK: doppelter Name wird als TmuxDuplicateError gemeldet");

  // Präfix darf nicht treffen: Löschen von "tmuxcheck-" darf unsere Session nicht beenden.
  await assert.rejects(realTmux.kill(name.slice(0, -1)));
  assert.ok((await realTmux.listNames()).has(name), "Präfix-Kill hat die Session getroffen");
  console.log("OK: kill trifft nur exakte Namen");
} finally {
  await realTmux.kill(name).catch(() => {});
}
assert.ok(!(await realTmux.listNames()).has(name), "Session läuft nach kill noch");
console.log("OK: kill");
