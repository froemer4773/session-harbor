// Bautest für node-pty: startet ein Pseudo-Terminal und, falls tmux vorhanden ist,
// hängt es per `tmux attach` an eine Wegwerf-Session. Aufruf: npm run pty-check
import { execFileSync } from "node:child_process";
import pty from "node-pty";

function runInPty(file: string, args: string[], expect: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    const term = pty.spawn(file, args, {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      env: process.env as Record<string, string>,
    });
    let out = "";
    const timer = setTimeout(() => {
      term.kill();
      reject(new Error(`Timeout, erwartet "${expect}", erhalten: ${JSON.stringify(out)}`));
    }, timeoutMs);
    term.onData((d) => {
      out += d;
      if (out.includes(expect)) {
        clearTimeout(timer);
        term.kill();
        resolve(out);
      }
    });
  });
}

function hasTmux(): boolean {
  try {
    execFileSync("tmux", ["-V"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

await runInPty(process.execPath, ["-e", "console.log('pty-ok')"], "pty-ok");
console.log("OK: node-pty startet ein Pseudo-Terminal.");

if (!hasTmux()) {
  console.log("tmux nicht gefunden, tmux-Test übersprungen.");
} else {
  const name = `ptycheck-${process.pid}`;
  execFileSync("tmux", ["new-session", "-d", "-s", name, "sh", "-c", "echo tmux-ok; sleep 30"]);
  try {
    await runInPty("tmux", ["attach", "-t", name], "tmux-ok");
    console.log("OK: `tmux attach` über node-pty funktioniert.");
  } finally {
    execFileSync("tmux", ["kill-session", "-t", name]);
  }
}
