import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// Version aus der beim Build geschriebenen version.json (scripts/version.mjs); ohne sie „dev“ (z. B. im Dev-Server).
function appVersion() {
  try {
    return JSON.parse(readFileSync(new URL("../version.json", import.meta.url), "utf8"));
  } catch {
    return { version: "dev", commit: "dev", builtAt: "" };
  }
}

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  // Nötig wegen @xterm/xterm 6.0.0: Bei dem Vite-Standardziel (es2020) formt esbuild `||=` um und
  // erzeugt dabei einen Zugriff auf eine nicht deklarierte Variable ("i is not defined" in
  // InputHandler.requestMode, xtermjs/xterm.js#5800, evanw/esbuild#4508). Dadurch bleibt die
  // Anzeige beim ersten Modus-Abfragen (DECRQM) von tmux/Claude Code stehen.
  build: { target: "es2022" },
  server: { proxy: { "/api": "http://127.0.0.1:3100" } },
});
