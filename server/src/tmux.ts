import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Schmale Schnittstelle zu tmux, damit sich die Session-Logik ohne echtes tmux testen lässt.
// Alle Aufrufe über execFile, nie über eine Shell.
export interface TmuxDriver {
  listNames(): Promise<Set<string>>;
  start(name: string, cwd: string, argv: string[]): Promise<void>;
  kill(name: string): Promise<void>;
}

export class TmuxDuplicateError extends Error {}

export const realTmux: TmuxDriver = {
  async listNames() {
    try {
      const { stdout } = await run("tmux", ["list-sessions", "-F", "#{session_name}"]);
      return new Set(stdout.split("\n").filter(Boolean));
    } catch (err) {
      // Exit-Code 1 heißt: kein tmux-Server läuft, also gibt es keine Sessions.
      if ((err as { code?: number }).code === 1) return new Set<string>();
      throw err;
    }
  },

  async start(name, cwd, argv) {
    try {
      await run("tmux", ["new-session", "-d", "-s", name, "-c", cwd, ...argv]);
    } catch (err) {
      if (String((err as { stderr?: string }).stderr).includes("duplicate session")) {
        throw new TmuxDuplicateError(name);
      }
      throw err;
    }
  },

  async kill(name) {
    // "=" erzwingt exakten Namensvergleich statt Präfix-Treffer.
    await run("tmux", ["kill-session", "-t", `=${name}`]);
  },
};
