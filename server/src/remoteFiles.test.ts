import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { code, describeSessionFiles, opts, src, text } from "./filesContract.js";
import { FilesError } from "./filesPath.js";
import { remoteFiles } from "./remoteFiles.js";
import type { SessionFiles } from "./sessionTargets.js";
import { sshArgs, type RunResult, type SshProc } from "./ssh.js";
import { ShSsh } from "./testSupport.js";

// Die echten Skripte laufen lokal mit `sh -c` (ShSsh) gegen einen Wegwerf-Ordner, nie gegen ssh oder einen Host.
// Die Skripte brauchen Linux mit GNU-Werkzeugen.
const linux = process.platform === "linux";

function viaSh(root: string, ssh = new ShSsh(), idleMs?: number): SessionFiles {
  const args = (command: string) => sshArgs({ target: { address: "192.0.2.9", port: 22, username: "pi" }, keyFile: "/k", knownHostsFile: "/h", command: [command] });
  return remoteFiles({
    exec: (command) => ssh.run(args(command), { timeout: 20_000 }),
    spawn: (command) => ssh.spawn(args(command), { timeout: 20_000 }),
    root: async () => root,
    idleMs,
  });
}

/** Zerlegt einen Befehl wie eine POSIX-Shell; Sonderzeichen außerhalb einfacher Anführungszeichen lassen den Test scheitern. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let cur: string | undefined;
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quoted) {
      if (ch === "'") quoted = false;
      else cur += ch;
    } else if (ch === "'") {
      quoted = true;
      cur ??= "";
    } else if (ch === "\\" && command[i + 1] === "'") {
      cur = (cur ?? "") + "'";
      i++;
    } else if (ch === " ") {
      if (cur !== undefined) words.push(cur);
      cur = undefined;
    } else if (/[A-Za-z0-9._\-/]/.test(ch)) {
      cur = (cur ?? "") + ch;
    } else {
      throw new Error(`Sonderzeichen ${JSON.stringify(ch)} außerhalb von Anführungszeichen in: ${command.slice(0, 80)}`);
    }
  }
  if (quoted) throw new Error("Anführungszeichen nicht geschlossen");
  if (cur !== undefined) words.push(cur);
  return words;
}

describe.skipIf(!linux)("remoteFiles", () => {
  describeSessionFiles("remoteFiles (Vertrag)", (root) => viaSh(root), (env) => {
    const inRoot = (...p: string[]) => path.join(env.root, ...p);
    const put = (rel: string, content = "x") => writeFileSync(inRoot(rel), content);

    it("zählt einen Dateinamen mit Zeilenumbruch oder Tabulator als übersprungen", async () => {
      put("zeile\numbruch");
      put("tab\tulator");
      put("ok");
      expect(await env.files.list([])).toMatchObject({ entries: [{ name: "ok" }], skipped: 2 });
    });

    it("kommt mit Leerzeichen, Anführungszeichen und Sonderzeichen in Namen in jeder Aktion zurecht", async () => {
      const names = ["mit leer", "ein'zel", 'dop"pelt', "dollar$HOME", "back`id`tick", "semi;colon", "stern*", "-minus", "a&b|c>d<e", "ü ö 日本"];
      for (const n of names) await env.files.write([n], src(`inhalt ${n}`), opts());
      expect((await env.files.list([])).entries.map((e) => e.name).sort()).toEqual([...names].sort());
      for (const n of names) {
        expect(await text((await env.files.read([n])).stream)).toBe(`inhalt ${n}`);
        expect((await env.files.stat([n])).name).toBe(n);
      }
      await env.files.mkdir(["ord ner'; x"]);
      for (const n of names) await env.files.rename([n], ["ord ner'; x", `neu ${n}`]);
      expect(readdirSync(inRoot("ord ner'; x")).length).toBe(names.length);
      expect(readdirSync(env.root)).toEqual(["ord ner'; x"]);
      await env.files.remove(["ord ner'; x"]);
      expect(readdirSync(env.root)).toEqual([]);
    });

    it("kommt mit einer Wurzel zurecht, die Leerzeichen und Anführungszeichen enthält", async () => {
      const odd = path.join(env.base, "mein projekt's $x");
      mkdirSync(odd);
      const files = viaSh(odd);
      await files.write(["a b"], src("x"), opts());
      await files.mkdir(["d e"]);
      await files.rename(["a b"], ["d e", "a b"]);
      expect(readFileSync(path.join(odd, "d e", "a b"), "utf8")).toBe("x");
      expect((await files.list(["d e"])).entries.map((e) => e.name)).toEqual(["a b"]);
    });

    it("liefert beim Lesen auch Inhalt über mehrere Stücke und mit Zeilenumbrüchen unverändert", async () => {
      const big = Buffer.alloc(3 * 1024 * 1024 + 7);
      for (let i = 0; i < big.length; i++) big[i] = i % 251;
      big[100] = 10;
      writeFileSync(inRoot("gross"), big);
      const { size, stream } = await env.files.read(["gross"]);
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      expect(size).toBe(big.length);
      expect(Buffer.concat(chunks).equals(big)).toBe(true);
    });

    it("hinterlässt keine Teildatei, wenn die Quelle nach den ersten Bytes wirft", async () => {
      const broken = Readable.from((async function* () {
        yield Buffer.from("halb");
        await new Promise((r) => setTimeout(r, 30));
        throw new Error("Verbindung weg");
      })());
      expect(await code(env.files.write(["a"], broken, opts()))).toBe("ioError");
      expect(readdirSync(env.root)).toEqual([]);
    });

    it("hinterlässt keine Teildatei, wenn der Upload über maxBytes geht oder der Name belegt ist", async () => {
      expect(await code(env.files.write(["a"], src("abc", "def"), opts({ maxBytes: 4 })))).toBe("tooLarge");
      put("b", "alt");
      expect(await code(env.files.write(["b"], src("neu"), opts()))).toBe("exists");
      expect(readdirSync(env.root)).toEqual(["b"]);
    });

    it("schreibt auch eine leere Datei", async () => {
      expect(await env.files.write(["leer"], src(), opts())).toEqual({ size: 0 });
      expect(readFileSync(inRoot("leer"), "utf8")).toBe("");
    });

    it("kommt ohne Hardlinks aus (ln scheitert)", async () => {
      const shim = mkdtempSync(path.join(tmpdir(), "session-harbor-shim-"));
      try {
        writeFileSync(path.join(shim, "ln"), "#!/bin/sh\nexit 1\n");
        chmodSync(path.join(shim, "ln"), 0o755);
        const files = viaSh(env.root, new ShSsh({ PATH: `${shim}:${process.env.PATH}` }));
        await files.write(["a"], src("neu"), opts());
        expect(readFileSync(inRoot("a"), "utf8")).toBe("neu");
        expect(await code(files.write(["a"], src("x"), opts()))).toBe("exists");
        await files.rename(["a"], ["b"]);
        expect(readdirSync(env.root)).toEqual(["b"]);
        put("c");
        expect(await code(files.rename(["c"], ["b"]))).toBe("exists");
        expect(readdirSync(env.root).sort()).toEqual(["b", "c"]);
      } finally {
        rmSync(shim, { recursive: true, force: true });
      }
    });

    it("hängt nicht, wenn der Prozess keine Daten mehr annimmt, und räumt die Teildatei weg", async () => {
      const real = new ShSsh();
      const args = (command: string) => sshArgs({ target: { address: "192.0.2.9", port: 22, username: "pi" }, keyFile: "/k", knownHostsFile: "/h", command: [command] });
      let hung = false;
      const files = remoteFiles({
        exec: (command) => real.run(args(command), { timeout: 20_000 }),
        spawn(command) {
          const proc = real.spawn(args(command), { timeout: 20_000 });
          if (!command.includes("exec cat")) return proc;
          hung = true;
          // stdin nimmt nie etwas an: der Rückruf von write kommt nicht
          return { ...proc, stdin: new Writable({ write() {} }) };
        },
        root: async () => env.root,
        idleMs: 300,
      });
      expect(await code(files.write(["a"], src("daten"), opts()))).toBe("ioError");
      expect(hung).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect(readdirSync(env.root)).toEqual([]);
    });
  });

  describe("Quoting", () => {
    it("setzt Pfade nur als gequotete Zeichenkette ein: `a'; rm -rf ~; '` startet keinen zweiten Befehl", async () => {
      const base = mkdtempSync(path.join(tmpdir(), "session-harbor-quote-"));
      try {
        const home = path.join(base, "home");
        const root = path.join(base, "projekt");
        mkdirSync(home);
        mkdirSync(root);
        writeFileSync(path.join(home, "canary"), "lebt");
        mkdirSync(path.join(home, "canary-dir"));
        const evil = "a'; rm -rf ~; '";
        const commands: string[] = [];
        const ssh = new ShSsh({ HOME: home });
        const args = (command: string) => sshArgs({ target: { address: "192.0.2.9", port: 22, username: "pi" }, keyFile: "/k", knownHostsFile: "/h", command: [command] });
        const files = remoteFiles({
          exec: (c) => (commands.push(c), ssh.run(args(c), { timeout: 20_000 })),
          spawn: (c) => (commands.push(c), ssh.spawn(args(c), { timeout: 20_000 })),
          root: async () => root,
        });
        await files.write([evil], src("x"), opts());
        await files.mkdir([`${evil} dir`]);
        await files.rename([evil], [`${evil} neu`]);
        expect((await files.list([])).entries.map((e) => e.name).sort()).toEqual([`${evil} dir`, `${evil} neu`]);
        await files.remove([`${evil} neu`]);
        await files.remove([`${evil} dir`]);
        expect(readdirSync(root)).toEqual([]);
        expect(readFileSync(path.join(home, "canary"), "utf8")).toBe("lebt");
        expect(existsSync(path.join(home, "canary-dir"))).toBe(true);
        // Jeder Befehl besteht nur aus Wörtern: Außerhalb einfacher Anführungszeichen steht kein Sonderzeichen, der Name
        // ist also immer genau ein Argument und nie Teil eines weiteren Befehls.
        const allWords = commands.map(shellWords);
        expect(allWords.flat().some((w) => w.includes(evil))).toBe(true);
        for (const w of allWords) expect(["sh", "rm"]).toContain(w[0]);
        for (const w of allWords) expect(w.slice(0, 2).join(" ")).toMatch(/^(sh -c|rm -f)$/);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });

  describe("Fehler des Hosts", () => {
    const down: RunResult = { stdout: "", stderr: "ssh: connect to host 192.0.2.9 port 22: Connection refused", code: 255 };
    const deadProc = (): SshProc => ({
      stdin: new Writable({ write: (_c, _e, cb) => cb() }),
      stdout: new PassThrough().end(),
      stderr: Promise.resolve(down.stderr),
      exit: Promise.resolve(255),
      kill() {},
    });
    const unreachable = remoteFiles({ exec: async () => down, spawn: deadProc, root: async () => "/srv/projekt" });

    it("meldet einen nicht erreichbaren Host als hostUnreachable, ohne Adresse oder Pfad in der Meldung", async () => {
      for (const call of [
        () => unreachable.list([]),
        () => unreachable.stat(["a"]),
        () => unreachable.read(["a"]),
        () => unreachable.write(["a"], src("x"), opts()),
        () => unreachable.mkdir(["a"]),
        () => unreachable.rename(["a"], ["b"]),
        () => unreachable.remove(["a"]),
      ]) {
        const err = await call().then(
          () => undefined,
          (e) => e,
        );
        expect(err).toBeInstanceOf(FilesError);
        expect(err.code).toBe("hostUnreachable");
        expect(err.message).not.toMatch(/192\.0\.2|srv|projekt|Connection/);
      }
    });

    it("gibt Texte von ssh oder dem Host nie weiter", async () => {
      const files = remoteFiles({
        exec: async () => ({ stdout: "", stderr: "cat: /home/pi/geheim: Permission denied", code: 1 }),
        spawn: deadProc,
        root: async () => "/srv/projekt",
      });
      const err = await files.stat(["a"]).catch((e) => e);
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(err.message).not.toMatch(/geheim|home|srv/);
    });

    it("archive ist noch nicht umgesetzt", () => {
      expect(() => unreachable.archive([["a"]])).toThrow(FilesError);
    });
  });
});
