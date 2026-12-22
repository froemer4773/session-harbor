// Prüft den Weg des Web-Terminals ohne Browser: genau dieselbe Startart wie die App
// (realSpawnPty mit eingeschränkter Umgebung, `tmux -u attach-session -t =NAME`) an eine
// Wegwerf-Session, und wartet auf deren erste Ausgabe. Aufruf: npm run terminal-check -w server
import { realSpawnPty } from "../terminal.js";
import { realTmux } from "../tmux.js";

const name = `termcheck-${process.pid}`;
await realTmux.start(name, process.cwd(), ["sh", "-c", "echo terminal-ok; sleep 60"]);

let ok = false;
try {
  const term = await realSpawnPty("tmux", ["-u", "attach-session", "-t", `=${name}`, ";", "set-option", "mouse", "on"], { cols: 100, rows: 30 });
  let out = "";
  let exited: { exitCode: number; signal?: number } | undefined;
  term.onData((d) => (out += d));
  term.onExit((e) => (exited = e));

  const deadline = Date.now() + 6000;
  while (!out.includes("terminal-ok") && !exited && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }

  if (out.includes("terminal-ok")) {
    console.log(`OK: erste Ausgabe kommt an (${out.length} Zeichen).`);
    ok = true;
  } else if (exited) {
    console.log(`FEHLER: tmux-Client sofort beendet (exitCode ${exited.exitCode}). Ausgabe: ${JSON.stringify(out)}`);
  } else {
    console.log(`FEHLER: keine Ausgabe innerhalb von 6 s. Bisher: ${JSON.stringify(out)}`);
  }
  try {
    term.kill();
  } catch {
    /* schon beendet */
  }
} finally {
  await realTmux.kill(name).catch(() => {});
}
process.exit(ok ? 0 : 1);
