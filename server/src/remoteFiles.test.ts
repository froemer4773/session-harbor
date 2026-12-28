import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { code, describeSessionFiles, opts, src, text } from "./filesContract.js";
import { FilesError } from "./filesPath.js";
import { FILES_IDLE_MS } from "./filesPath.js";
import { ARCHIVE_TAR, remoteFiles } from "./remoteFiles.js";
import type { SessionFiles } from "./sessionTargets.js";
import { lazySshProc, sshArgs, type RunResult, type SshProc } from "./ssh.js";
import { collect, readZip, ShSsh } from "./testSupport.js";

// Die echten Skripte laufen lokal mit `sh -c` (ShSsh) gegen einen Wegwerf-Ordner, nie gegen ssh oder einen Host.
// Die Skripte brauchen Linux mit GNU-Werkzeugen.
const linux = process.platform === "linux";

const sshArgsFor = (command: string) =>
  sshArgs({ target: { address: "192.0.2.9", port: 22, username: "pi" }, keyFile: "/k", knownHostsFile: "/h", command: [command] });

/** `lazy`: wie in hosts.ts über `lazySshProc` (die Argumente liegen erst später vor). `ssh.spawn` bekommt `spawnIdleMs` als Leerlauf. */
function viaSh(root: string, ssh = new ShSsh(), idleMs?: number, lazy = false, spawnIdleMs = 20_000): SessionFiles {
  const args = sshArgsFor;
  return remoteFiles({
    exec: (command) => ssh.run(args(command), { timeout: 20_000 }),
    spawn: (command) =>
      lazy ? lazySshProc(async () => ssh.spawn(args(command), { timeout: spawnIdleMs })) : ssh.spawn(args(command), { timeout: spawnIdleMs }),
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

    /** Legt einen Ordner mit Wrapper-Skripten an; er steht dem PATH voran. */
    function shimDir(scripts: Record<string, string>): string {
      const shim = mkdtempSync(path.join(tmpdir(), "session-harbor-shim-"));
      for (const [name, body] of Object.entries(scripts)) {
        writeFileSync(path.join(shim, name), `#!/bin/sh\n${body}\n`);
        chmodSync(path.join(shim, name), 0o755);
      }
      return shim;
    }
    const lnShim = '[ -n "${LN_ERR:-}" ] && echo "ln: failed to create hard link: $LN_ERR" >&2\nexit 1';

    it.each(["Operation not permitted", "Operation not supported", "Invalid cross-device link"])("kommt ohne Hardlinks aus (ln scheitert mit „%s“)", async (message) => {
      const shim = shimDir({ ln: lnShim });
      try {
        const files = viaSh(env.root, new ShSsh({ PATH: `${shim}:${process.env.PATH}`, LN_ERR: message }));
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

    it("bei anderen ln-Fehlern entscheidet der Zustand: Das Ziel fehlt, dann Rückfall mit mv -n (kein Überschreiben, keine Teildatei); „File exists“ bleibt exists", async () => {
      const shim = shimDir({ ln: lnShim });
      try {
        put("c", "alt");
        const other = viaSh(env.root, new ShSsh({ PATH: `${shim}:${process.env.PATH}`, LN_ERR: "Permission denied" }));
        await other.write(["neu"], src("x"), opts());
        await other.rename(["c"], ["d"]);
        expect(readdirSync(env.root).sort()).toEqual(["d", "neu"]);
        const exists = viaSh(env.root, new ShSsh({ PATH: `${shim}:${process.env.PATH}`, LN_ERR: "File exists" }));
        expect(await code(exists.write(["neu"], src("y"), opts()))).toBe("exists");
        expect(readFileSync(path.join(env.root, "neu"), "utf8")).toBe("x");
        expect(readdirSync(env.root).sort()).toEqual(["d", "neu"]);
      } finally {
        rmSync(shim, { recursive: true, force: true });
      }
    });

    it("liest nichts von außerhalb, wenn die Datei nach der Prüfung durch einen Symlink ersetzt wird (Rennen beim Öffnen)", async () => {
      const real = spawnSync("sh", ["-c", "command -v realpath"], { encoding: "utf8" }).stdout.trim();
      const shim = shimDir({
        realpath: '"$REALP" "$@"; s=$?\nlast=; for a; do last=$a; done\nif [ "$last" = "$SWAP_PATH" ]; then rm -f "$last"; ln -s "$SWAP_TO" "$last"; fi\nexit $s',
      });
      try {
        put("f", "innen");
        const files = viaSh(env.root, new ShSsh({ PATH: `${shim}:${process.env.PATH}`, REALP: real, SWAP_PATH: path.join(realpathSync(env.root), "f"), SWAP_TO: path.join(env.outside, "geheim.txt") }));
        expect(await code(files.read(["f"]))).toBe("outsideRoot");
      } finally {
        rmSync(shim, { recursive: true, force: true });
      }
    });

    it("lehnt einen Upload ab, wenn der Zielordner zwischen Schritt A und B durch einen Symlink nach draußen ersetzt wird", async () => {
      mkdirSync(inRoot("sub"));
      const ssh = new ShSsh();
      const files = remoteFiles({
        exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
        spawn(c) {
          if (c.includes("exec cat")) {
            renameSync(inRoot("sub"), inRoot("sub.alt"));
            symlinkSync(env.outside, inRoot("sub"));
          }
          return ssh.spawn(sshArgsFor(c), { timeout: 20_000 });
        },
        root: async () => env.root,
      });
      expect(await code(files.write(["sub", "a"], src("daten"), opts()))).toBe("outsideRoot");
      expect(readdirSync(env.outside)).toEqual(["geheim.txt"]);
    });

    it("meldet bei einem früh endenden Prozess den Exit-Code, nicht den Schreibfehler (großer Upload, Ziel nach draußen getauscht)", async () => {
      mkdirSync(inRoot("sub"));
      const ssh = new ShSsh();
      const files = remoteFiles({
        exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
        spawn(c) {
          if (c.includes("exec cat")) {
            renameSync(inRoot("sub"), inRoot("sub.alt"));
            symlinkSync(env.outside, inRoot("sub"));
          }
          return ssh.spawn(sshArgsFor(c), { timeout: 20_000 });
        },
        root: async () => env.root,
      });
      for (let i = 0; i < 5; i++) {
        mkdirSync(inRoot("sub"), { recursive: true });
        const big = Readable.from((async function* () {
          for (let k = 0; k < 40; k++) yield Buffer.alloc(256 * 1024, 1);
        })());
        expect(await code(files.write(["sub", `a${i}`], big, opts({ maxBytes: 100 * 1024 * 1024 })))).toBe("outsideRoot");
        rmSync(inRoot("sub"), { force: true });
        rmSync(inRoot("sub.alt"), { recursive: true, force: true });
      }
      expect(readdirSync(env.outside)).toEqual(["geheim.txt"]);
    });

    it("lässt nach einem Schreibfehler und nach dem Aufräumen keinen langen Zeitgeber zurück", async () => {
      mkdirSync(inRoot("sub"));
      const ssh = new ShSsh();
      const files = remoteFiles({
        exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
        spawn(c) {
          if (c.includes("exec cat")) {
            renameSync(inRoot("sub"), inRoot("sub.alt"));
            symlinkSync(env.outside, inRoot("sub"));
          }
          return ssh.spawn(sshArgsFor(c), { timeout: 20_000 });
        },
        root: async () => env.root,
        idleMs: 60_000,
      });
      const live = new Set<unknown>();
      const { setTimeout: realSet, clearTimeout: realClear } = globalThis;
      globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if ((ms ?? 0) < 1000) return realSet(fn, ms, ...rest);
        const timer = realSet(() => (live.delete(timer), fn()), ms, ...rest);
        live.add(timer);
        return timer;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((timer: Parameters<typeof clearTimeout>[0]) => (live.delete(timer), realClear(timer))) as typeof clearTimeout;
      try {
        const big = Readable.from((async function* () {
          for (let k = 0; k < 40; k++) yield Buffer.alloc(256 * 1024, 1);
        })());
        expect(await code(files.write(["sub", "a"], big, opts({ maxBytes: 100 * 1024 * 1024 })))).toBe("outsideRoot");
        expect(live.size).toBe(0);
      } finally {
        globalThis.setTimeout = realSet;
        globalThis.clearTimeout = realClear;
      }
    });

    it("lässt nach einem Lesen keinen sleep des Wächters zurück und beendet ein langsam gelesenes Lesen nicht", async () => {
      const realSleep = spawnSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
      const shim = shimDir({ sleep: 'echo $$ >> "$PIDFILE"\nexec "$REALSLEEP" "$@"' });
      const pidFile = path.join(env.base, "sleep-pids");
      try {
        const big = Buffer.alloc(6 * 1024 * 1024, 7);
        writeFileSync(inRoot("gross"), big);
        const sh = new ShSsh({ PATH: `${shim}:${process.env.PATH}`, REALSLEEP: realSleep, PIDFILE: pidFile });
        const files = remoteFiles({
          exec: (c) => sh.run(sshArgsFor(c), { timeout: 20_000 }),
          spawn: (c) => sh.spawn(sshArgsFor(c), { timeout: 20_000 }),
          root: async () => env.root,
          openTimeoutSec: 1,
        });
        const { stream } = await files.read(["gross"]);
        await new Promise((r) => setTimeout(r, 1500)); // länger als die Frist: Gegendruck hält das Lesen an
        const chunks: Buffer[] = [];
        for await (const c of stream) chunks.push(c as Buffer);
        expect(Buffer.concat(chunks).equals(big)).toBe(true);
        // Meist wird der Wächter beendet, bevor er sein erstes sleep startet; dann gibt es keine Datei.
        const pids = existsSync(pidFile) ? readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number) : [];
        const alive = () => pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
        for (let i = 0; i < 20 && alive().length > 0; i++) await new Promise((r) => setTimeout(r, 100));
        expect(alive()).toEqual([]); // spätestens nach einem Schritt des Wächters (0,2 s) ist kein sleep mehr da
      } finally {
        rmSync(shim, { recursive: true, force: true });
      }
    });

    it("hängt bei einer FIFO anstelle der Datei nicht, sondern meldet sofort ioError", async () => {
      spawnSync("mkfifo", [inRoot("fifo")]);
      const t0 = Date.now();
      expect(await code(env.files.read(["fifo"]))).toBe("ioError");
      expect(Date.now() - t0).toBeLessThan(3000);
    });

    it("löscht auch über die alte Gesamtgrenze hinaus, solange Fortschritt kommt, und bricht bei Stillstand ab", async () => {
      put("a");
      const ssh = new ShSsh();
      const make = (replacement: string) =>
        remoteFiles({
          exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
          spawn: (c) => ssh.spawn(sshArgsFor(c.includes("rm -rfv") ? replacement : c), { timeout: 20_000 }),
          root: async () => env.root,
          idleMs: 300,
        });
      const t0 = Date.now();
      await make("i=0; while [ $i -lt 8 ]; do echo x; sleep 0.1; i=$((i+1)); done").remove(["a"]);
      expect(Date.now() - t0).toBeGreaterThan(600); // länger als die Grenze, aber mit Fortschritt
      const t1 = Date.now();
      expect(await code(make("exec sleep 5").remove(["a"]))).toBe("ioError");
      expect(Date.now() - t1).toBeLessThan(2500);
      expect(existsSync(inRoot("a"))).toBe(true); // die Ersatzbefehle löschen nichts
      await viaSh(env.root).remove(["a"]); // das echte rm
      expect(existsSync(inRoot("a"))).toBe(false);
    });

    it("räumt die Teildatei auch weg, wenn Schritt A nach dem Anlegen zu lange dauert", async () => {
      const ssh = new ShSsh();
      const files = remoteFiles({
        async exec(c) {
          const r = await ssh.run(sshArgsFor(c), { timeout: 20_000 });
          if (c.includes("umask 077")) await new Promise((res) => setTimeout(res, 1500)); // Antwort kommt zu spät
          return r;
        },
        spawn: (c) => ssh.spawn(sshArgsFor(c), { timeout: 20_000 }),
        root: async () => env.root,
        idleMs: 300,
      });
      expect(await code(files.write(["a"], src("x"), opts()))).toBe("ioError");
      expect(readdirSync(env.root)).toEqual([]);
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

  describeSessionFiles("remoteFiles über lazySshProc (Vertrag)", (root) => viaSh(root, new ShSsh(), undefined, true));

  describe("lazySshProc", () => {
    let base: string;
    beforeEach(() => {
      base = mkdtempSync(path.join(tmpdir(), "session-harbor-lazy-"));
    });
    afterEach(() => rmSync(base, { recursive: true, force: true }));

    /** Ersetzt den Befehl, der `marker` enthält, durch `replacement` (z. B. ein Prozess, der verstummt oder endet). */
    function withCommand(marker: string, replacement: string, spawnIdleMs: number): SessionFiles {
      const ssh = new ShSsh();
      return remoteFiles({
        exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
        spawn: (c) => lazySshProc(async () => ssh.spawn(sshArgsFor(c.includes(marker) ? replacement : c), { timeout: spawnIdleMs })),
        root: async () => base,
        idleMs: 10_000,
      });
    }

    it("beendet den Download mit ioError, wenn der Prozess verstummt (Leerlauf-Abbruch)", async () => {
      const files = withCommand("head -c", "printf '5\\nab'; exec sleep 30", 300);
      const t0 = Date.now();
      const { size, stream } = await files.read(["a"]);
      expect(size).toBe(5);
      const err = await text(stream).then(
        () => undefined,
        (e) => e,
      );
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(Date.now() - t0).toBeLessThan(3000);
    });

    it("hält einen Upload aus, dessen Prozess sofort endet (EPIPE): ioError, keine unbehandelten Fehler, keine Teildatei", async () => {
      const unhandled: unknown[] = [];
      const onErr = (e: unknown) => unhandled.push(e);
      process.on("uncaughtException", onErr);
      process.on("unhandledRejection", onErr);
      try {
        const files = withCommand("exec cat", "exit 0", 5000);
        const big = Readable.from((async function* () {
          for (let i = 0; i < 8; i++) {
            yield Buffer.alloc(256 * 1024, 1);
            await new Promise((r) => setTimeout(r, 20));
          }
        })());
        expect(await code(files.write(["a"], big, opts({ maxBytes: 10 * 1024 * 1024 })))).toBe("ioError");
        await new Promise((r) => setTimeout(r, 200));
        expect(unhandled).toEqual([]);
        expect(readdirSync(base)).toEqual([]);
      } finally {
        process.off("uncaughtException", onErr);
        process.off("unhandledRejection", onErr);
      }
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

    it("archive meldet einen nicht erreichbaren Host als Fehler des Stroms, vor dem ersten Byte", async () => {
      const err = await collect(unreachable.archive([["a"]])).catch((e) => e);
      expect(err).toMatchObject({ name: "FilesError", code: "hostUnreachable" });
      expect(err.message).not.toMatch(/192\.0\.2|srv|projekt|Connection/);
    });
  });

  describe("Leerlauf, Löschen in einem Aufruf, Grund im Log", () => {
    it("die Leerlauffrist gegenüber dem Host entspricht der des Servers (60 s), nicht weniger", async () => {
      expect(FILES_IDLE_MS).toBe(60_000);
      vi.useFakeTimers();
      try {
        const files = remoteFiles({ exec: () => new Promise(() => {}), spawn: () => { throw new Error("nicht gebraucht"); }, root: async () => "/srv/projekt" });
        const result = files.stat(["a"]).then(() => "fertig", (e) => (e as FilesError).code);
        await vi.advanceTimersByTimeAsync(59_000);
        expect(await Promise.race([result, Promise.resolve("offen")])).toBe("offen");
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await result).toBe("ioError");
      } finally {
        vi.useRealTimers();
      }
    });

    const failing = (code: number, stderr: string) =>
      remoteFiles({ exec: async () => ({ stdout: "", stderr, code }), spawn: () => { throw new Error("nicht gebraucht"); }, root: async () => "/srv/projekt" });
    const reasonOf = async (code: number, stderr: string) => ((await failing(code, stderr).stat(["a"]).catch((e) => e)) as FilesError).message;

    it("der Grund im Log nennt Werkzeug und Art des Fehlers, nie Pfade, Adresse oder Schlüssel", async () => {
      expect(await reasonOf(127, "sh: 1: /usr/local/bin/realpath: not found")).toBe("file operation failed (exit 127: tool missing on host)");
      // dash und bash melden ein fehlendes Programm unterschiedlich; genannt wird das Werkzeug, nicht „sh“
      expect(await reasonOf(1, "sh: 1: realpath: not found")).toBe("file operation failed (exit 1: realpath: not found)");
      expect(await reasonOf(1, "sh: realpath: command not found")).toBe("file operation failed (exit 1: realpath: command not found)");
      expect(await reasonOf(1, "/bin/sh: line 3: find: command not found")).toBe("file operation failed (exit 1: find: command not found)");
      expect(await reasonOf(1, "sh: 1: cannot open /home/pi/x: Permission denied")).toBe("file operation failed (exit 1: sh: Permission denied)");
      expect(await reasonOf(1, "tar: /home/pi/tmux_projects/geheim/x: Cannot open: Permission denied")).toBe("file operation failed (exit 1: tar: Permission denied)");
      expect(await reasonOf(2, "find: unrecognized option '-printf' for 192.0.2.9 /srv/projekt BEGIN OPENSSH PRIVATE KEY")).toBe("file operation failed (exit 2: find: unrecognized option)");
      expect(await reasonOf(1, "etwas ganz anderes /home/pi/x 192.0.2.9")).toBe("file operation failed (exit 1)");
      for (const text of [await reasonOf(1, "stat: cannot stat '/home/pi/x': No such file or directory"), await reasonOf(3, "sh: 1: /srv/p/tar: Permission denied")]) {
        expect(text).not.toMatch(/\/|192\.0|PRIVATE|home|srv/);
        expect(text.length).toBeLessThanOrEqual(100);
      }
    });

    it("removeMany löscht mehrere Einträge in EINEM ssh-Aufruf", async () => {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "rm-many-")));
      try {
        const root = path.join(dir, "projekt");
        mkdirSync(root);
        for (const n of ["a", "b", "c", "d", "e"]) writeFileSync(path.join(root, n), n);
        const ssh = new ShSsh();
        const done: string[] = [];
        await viaSh(root, ssh).removeMany([["a"], ["b"], ["c"], ["d"], ["e"]], (r) => done.push(r[0]!));
        expect(ssh.runs).toHaveLength(1);
        expect(done).toEqual(["a", "b", "c", "d", "e"]);
        expect(readdirSync(root)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  // Neuere Distributionen liefern Rust-Coreutils (uutils) mit anderen Fehlertexten und teils anderem Exit-Code von `mv -n`.
  // Die Skripte entscheiden darum nach dem Zustand des Dateisystems, nie nach Meldungen oder dem Exit-Code von `mv -n`.
  describe.skipIf(!linux)("Werkzeuge mit anderen Meldungen (uutils): Entscheidung nach dem Zustand", () => {
    let base: string;
    let root: string;
    let bin: string;
    beforeEach(() => {
      base = realpathSync(mkdtempSync(path.join(tmpdir(), "uutils-")));
      root = path.join(base, "projekt");
      bin = path.join(base, "bin");
      mkdirSync(root);
      mkdirSync(bin);
    });
    afterEach(() => rmSync(base, { recursive: true, force: true }));
    const inRoot = (...p: string[]) => path.join(root, ...p);
    const stub = (name: string, body: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    const filesWithStubs = () => viaSh(root, new ShSsh({ PATH: `${bin}:${process.env.PATH}` }));
    const realMv = spawnSync("sh", ["-c", "command -v mv"], { encoding: "utf8" }).stdout.trim();

    for (const message of ["boom", "ln: Zielpfad existiert bereits (lokalisiert)", "error: destination 'x' exists"]) {
      it(`ln scheitert mit „${message}“ und das Ziel existiert: exists, nichts wird überschrieben (write und rename)`, async () => {
        stub("ln", `echo '${message}' >&2; exit 1`);
        writeFileSync(inRoot("ziel"), "alt");
        writeFileSync(inRoot("quelle"), "neu");
        const files = filesWithStubs();
        expect(await code(files.write(["ziel"], src("neu"), opts()))).toBe("exists");
        expect(await code(files.rename(["quelle"], ["ziel"]))).toBe("exists");
        expect(readFileSync(inRoot("ziel"), "utf8")).toBe("alt");
        expect(readFileSync(inRoot("quelle"), "utf8")).toBe("neu");
        expect(readdirSync(root).filter((n) => n.includes(".part-"))).toEqual([]);
      });
    }

    it("ln scheitert unbekannt, das Ziel fehlt: sicherer Rückfall (mv -n), das Ergebnis ist da", async () => {
      stub("ln", "echo 'boom' >&2; exit 1");
      writeFileSync(inRoot("quelle"), "inhalt");
      const files = filesWithStubs();
      await files.write(["neu"], src("hallo"), opts());
      await files.rename(["quelle"], ["umbenannt"]);
      expect(readFileSync(inRoot("neu"), "utf8")).toBe("hallo");
      expect(readFileSync(inRoot("umbenannt"), "utf8")).toBe("inhalt");
      expect(readdirSync(root).sort()).toEqual(["neu", "umbenannt"]);
    });

    it("ln legt das Ziel erst an und scheitert dann (Rennen): exists, der fremde Inhalt bleibt", async () => {
      stub("ln", `echo dazwischen > "$4"; echo 'boom' >&2; exit 1`);
      const files = filesWithStubs();
      expect(await code(files.write(["ziel"], src("neu"), opts()))).toBe("exists");
      expect(readFileSync(inRoot("ziel"), "utf8")).toBe("dazwischen\n");
    });

    it("mv -n meldet Erfolg, ohne etwas zu bewegen (uutils, neueres GNU): kein Überschreiben, kein falscher Erfolg", async () => {
      stub("ln", "echo 'boom' >&2; exit 1");
      stub("mv", "exit 0"); // tut nichts und meldet 0
      writeFileSync(inRoot("quelle"), "inhalt");
      const files = filesWithStubs();
      expect(await code(files.rename(["quelle"], ["ziel"]))).toBe("ioError"); // Ziel fehlt, Quelle ist noch da: nicht als Erfolg melden
      expect(existsSync(inRoot("ziel"))).toBe(false);
      expect(readFileSync(inRoot("quelle"), "utf8")).toBe("inhalt");
      // Ein Ziel, das erst jetzt entsteht, wird nie überschrieben
      stub("ln", `echo fremd > "$4"; exit 1`);
      expect(await code(files.rename(["quelle"], ["ziel2"]))).toBe("exists");
      expect(readFileSync(inRoot("ziel2"), "utf8")).toBe("fremd\n");
      void realMv;
    });

    it("stat mit beliebigem Text: fehlt ein Pfad, ist es notFound, ist ein Teil keine Datei notADirectory, fehlt das Recht ioError", async () => {
      stub("stat", "echo 'zzz: unbekannter Fehler' >&2; exit 1");
      writeFileSync(inRoot("datei"), "x");
      mkdirSync(inRoot("gesperrt"));
      writeFileSync(inRoot("gesperrt", "x"), "x");
      symlinkSync("gibt-es-nicht", inRoot("tot"));
      const files = filesWithStubs();
      expect(await code(files.read(["fehlt"]))).toBe("notFound");
      expect(await code(files.read(["tot"]))).toBe("notFound");
      expect(await code(files.read(["fehlt", "x"]))).toBe("notFound");
      expect(await code(files.read(["datei", "x"]))).toBe("notADirectory");
      if (process.getuid?.() !== 0) {
        chmodSync(inRoot("gesperrt"), 0);
        try {
          expect(await code(files.read(["gesperrt", "x"]))).toBe("ioError");
        } finally {
          chmodSync(inRoot("gesperrt"), 0o700);
        }
      }
    });
  });

  describe.skipIf(!linux)("archive über tar (nur Fremdhost)", () => {
    let base: string;
    let root: string;
    let bin: string;
    beforeEach(() => {
      base = realpathSync(mkdtempSync(path.join(tmpdir(), "archive-remote-")));
      root = path.join(base, "projekt");
      bin = path.join(base, "bin");
      mkdirSync(root);
      mkdirSync(bin);
    });
    afterEach(() => rmSync(base, { recursive: true, force: true }));
    const inRoot = (...p: string[]) => path.join(root, ...p);
    const put = (rel: string, content = "x") => writeFileSync(inRoot(rel), content);
    const tarPath = spawnSync("sh", ["-c", "command -v tar"], { encoding: "utf8" }).stdout.trim();

    /** Ein vorgeschaltetes `tar`, das zuerst `hook` ausführt (Änderungen zwischen Liste und Packen), dann das echte. */
    function withTarHook(hook: string): { files: SessionFiles; ssh: ShSsh } {
      writeFileSync(path.join(bin, "tar"), `#!/bin/sh\n${hook}\nexec ${tarPath} "$@"\n`);
      chmodSync(path.join(bin, "tar"), 0o755);
      const ssh = new ShSsh({ PATH: `${bin}:${process.env.PATH}` });
      return { files: viaSh(root, ssh), ssh };
    }
    /** Ein `tar`, das gar nichts packt und nur mit `code` endet. */
    function withBrokenTar(script: string) {
      writeFileSync(path.join(bin, "tar"), `#!/bin/sh\n${script}\n`);
      chmodSync(path.join(bin, "tar"), 0o755);
      return viaSh(root, new ShSsh({ PATH: `${bin}:${process.env.PATH}` }));
    }
    const zipped = async (files: SessionFiles, ...a: Parameters<SessionFiles["archive"]>) =>
      Object.fromEntries(readZip(await collect(files.archive(...a))).map((e) => [e.name, e.data.toString()]));

    it("listet mit einem ssh-Aufruf und packt mit einem zweiten; Namen gelangen nur über stdin", async () => {
      mkdirSync(inRoot("d"));
      put("d/a", "a");
      put("d/ein'zel $(id)", "e");
      const ssh = new ShSsh();
      expect(await zipped(viaSh(root, ssh), [["d"]])).toEqual({ "d/a": "a", "d/ein'zel $(id)": "e" });
      expect(ssh.runs).toHaveLength(2);
      for (const run of ssh.runs) expect(run).not.toMatch(/zel \$\(id\)|'d'|d\/a'/);
    });

    it("startet kein tar, wenn es nur leere Ordner gibt", async () => {
      mkdirSync(inRoot("leer"));
      const ssh = new ShSsh();
      expect(await zipped(viaSh(root, ssh), [["leer"]])).toEqual({ "leer/": "" });
      expect(ssh.runs).toHaveLength(1);
    });

    it("bricht ab, wenn tar mit Exit ungleich 0 endet, und das ZIP wirkt nicht vollständig", async () => {
      put("a", "abc");
      const files = withBrokenTar(`${tarPath} "$@"; exit 2`);
      const chunks: Buffer[] = [];
      const err = await (async () => {
        try {
          for await (const c of files.archive([["a"]])) chunks.push(c as Buffer);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(() => readZip(Buffer.concat(chunks))).toThrow(); // kein Verzeichnis am Ende
    });

    it("bricht ab, wenn tar früh endet oder Unsinn liefert", async () => {
      put("a", "abc");
      expect(await code(zipped(withBrokenTar("head -c 100 /dev/zero"), [["a"]]))).toBe("ioError"); // Strom endet im Kopf
      expect(await code(zipped(withBrokenTar("head -c 2048 /dev/urandom"), [["a"]]))).toBe("ioError"); // keine Prüfsumme
      expect(await code(zipped(withBrokenTar(`${tarPath} "$@" | head -c 700`), [["a"]]))).toBe("ioError"); // mitten in den Daten
    });

    // Vereinbarter Unterschied zu lokal: Remote bricht bei jeder Änderung während des Packens ab (fail closed), lokal entfällt
    // eine gelöschte Datei und eine gekürzte kommt mit den gelesenen Bytes ins ZIP. Eine Wiederholung des Downloads ist
    // billig, ein stiller Datenfehler nicht.
    it("eine nach der Liste gelöschte Datei bricht den Strom ab (Unterschied zu lokal)", async () => {
      put("a", "a");
      put("b", "b");
      put("c", "c");
      const { files } = withTarHook(`rm -f '${inRoot("b")}'`);
      expect(await code(zipped(files, [["a"], ["b"], ["c"]]))).toBe("ioError");
    });

    it.skipIf(process.getuid?.() === 0)("eine nach der Liste unlesbar gewordene Datei bricht ab (Root liest alles, daher übersprungen)", async () => {
      put("a", "a");
      put("b", "b");
      const { files } = withTarHook(`chmod 0 '${inRoot("b")}'`);
      expect(await code(zipped(files, [["a"], ["b"]]))).toBe("ioError");
    });

    /** Liest das ZIP und führt `change` nach dem dritten Stück aus: Dann steckt tar mitten in einer großen Datei fest. */
    async function failsWhile(change: () => void, files: SessionFiles, ...rels: string[][]) {
      const chunks: Buffer[] = [];
      let err: unknown;
      try {
        let n = 0;
        for await (const c of files.archive(rels)) {
          if (++n === 3) change();
          chunks.push(c as Buffer);
        }
      } catch (e) {
        err = e;
      }
      return { err, zip: Buffer.concat(chunks) };
    }
    const big = () => Buffer.alloc(32 * 1024 * 1024, 7);

    it("eine beim Packen gekürzte Datei bricht ab, kein gültiges ZIP mit Nullen (Unterschied zu lokal)", async () => {
      writeFileSync(inRoot("a"), big());
      put("b", "b");
      const { err, zip } = await failsWhile(() => truncateSync(inRoot("a"), 1024 * 1024), viaSh(root), ["a"], ["b"]);
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(() => readZip(zip)).toThrow();
    });

    it("eine beim Packen gewachsene Datei bricht ab (Unterschied zu lokal)", async () => {
      writeFileSync(inRoot("a"), big());
      put("b", "b");
      const { err } = await failsWhile(() => appendFileSync(inRoot("a"), "mehr"), viaSh(root), ["a"], ["b"]);
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
    });

    it("eine beim Packen gelöschte Datei, die tar noch nicht erreicht hat, bricht ab (Unterschied zu lokal)", async () => {
      writeFileSync(inRoot("a"), big());
      put("b", "b");
      const { err, zip } = await failsWhile(() => rmSync(inRoot("b")), viaSh(root), ["a"], ["b"]);
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" }); // tar meldet die fehlende Datei mit Exit ≠ 0
      expect(() => readZip(zip)).toThrow();
    });

    describe("ein Elternordner wird gegen einen Symlink nach draußen getauscht", () => {
      const outsideDir = () => path.join(base, "draussen");
      beforeEach(() => {
        mkdirSync(outsideDir());
        writeFileSync(path.join(outsideDir(), "a"), "AUSSEN-GEHEIM");
        writeFileSync(path.join(outsideDir(), "x"), "AUSSEN-GEHEIM");
      });
      const swap = (name: string) => {
        renameSync(inRoot(name), inRoot(`${name}.alt`));
        symlinkSync(outsideDir(), inRoot(name));
      };

      it("zwischen Liste und tar: outsideRoot, nichts von draußen im Strom", async () => {
        mkdirSync(inRoot("d"));
        writeFileSync(inRoot("d", "a"), "i".repeat(13)); // gleiche Länge wie das Ziel draußen
        // Ein vorgeschaltetes find tauscht den Ordner, nachdem die Liste fertig ist (vor dem Start von tar).
        const realFind = spawnSync("sh", ["-c", "command -v find"], { encoding: "utf8" }).stdout.trim();
        writeFileSync(path.join(bin, "find"), `#!/bin/sh\n${realFind} "$@" || exit $?\nmv '${inRoot("d")}' '${inRoot("d.alt")}' 2>/dev/null && ln -s '${outsideDir()}' '${inRoot("d")}'\nexit 0\n`);
        chmodSync(path.join(bin, "find"), 0o755);
        const files = viaSh(root, new ShSsh({ PATH: `${bin}:${process.env.PATH}` }));
        const { err, zip } = await failsWhile(() => {}, files, ["d"]);
        expect(err).toMatchObject({ name: "FilesError", code: "outsideRoot" });
        expect(zip.includes("AUSSEN-GEHEIM")).toBe(false);
      });

      it("mitten im Strom, bevor tar den Ordner geöffnet hat (späterer Lauf): outsideRoot", async () => {
        // Ein Lauf hat höchstens 6 Ordner: d0 bis d5 im ersten Lauf, d6 im zweiten, den das Skript erst danach öffnet.
        for (let i = 0; i <= 6; i++) mkdirSync(inRoot(`d${i}`));
        writeFileSync(inRoot("d0", "a"), big());
        for (let i = 1; i <= 5; i++) writeFileSync(inRoot(`d${i}`, "a"), "i");
        writeFileSync(inRoot("d6", "x"), "i".repeat(13)); // gleiche Länge wie das Ziel draußen
        const { err, zip } = await failsWhile(() => swap("d6"), viaSh(root), ...Array.from({ length: 7 }, (_, i) => [`d${i}`]));
        expect(err).toMatchObject({ name: "FilesError", code: "outsideRoot" });
        expect(zip.includes("AUSSEN-GEHEIM")).toBe(false);
      });

      it("mitten im Strom bei einem Ordner im selben Lauf: gepackt wird der schon geöffnete, geprüfte Ordner", async () => {
        mkdirSync(inRoot("d"));
        mkdirSync(inRoot("e"));
        writeFileSync(inRoot("d", "a"), big());
        writeFileSync(inRoot("e", "x"), "i".repeat(13));
        const { err, zip } = await failsWhile(() => swap("e"), viaSh(root), ["d"], ["e"]);
        expect(err).toBeUndefined();
        expect(readZip(zip).find((e) => e.name === "e/x")!.data.toString()).toBe("i".repeat(13));
        expect(zip.includes("AUSSEN-GEHEIM")).toBe(false);
      });

      it("mitten im Strom im Ordner, den tar schon geöffnet hat: gepackt wird der geprüfte Ordner, nie der von draußen", async () => {
        mkdirSync(inRoot("d"));
        writeFileSync(inRoot("d", "a"), big());
        writeFileSync(inRoot("d", "b"), "i".repeat(13)); // gleiche Länge wie das Ziel draußen
        writeFileSync(path.join(outsideDir(), "b"), "AUSSEN-GEHEIM");
        const { err, zip } = await failsWhile(() => swap("d"), viaSh(root), ["d"]);
        expect(err).toBeUndefined();
        const entries = Object.fromEntries(readZip(zip).map((e) => [e.name, e.data.length]));
        expect(entries).toEqual({ "d/a": 32 * 1024 * 1024, "d/b": 13 });
        expect(zip.includes("AUSSEN-GEHEIM")).toBe(false);
      });
    });

    /**
     * Schreibt eine Attrappe für ein Werkzeug (`name`) in den vorgeschalteten Ordner. Sie hält ihre PID samt Startzeit in
     * `pids` fest (nach einem `exec` bleibt beides gleich). `afterEach` beendet übrig gebliebene Attrappen anhand dieser
     * Einträge, nie über ein Muster, und prüft, dass keine mehr läuft.
     */
    function standIn(name: string, body: string) {
      writeFileSync(
        path.join(bin, name),
        `#!/bin/sh\necho "$$ $(sed 's/.*) //' /proc/$$/stat | cut -d' ' -f20)" >> '${path.join(base, "pids")}'\n${body}\n`,
      );
      chmodSync(path.join(bin, name), 0o755);
    }
    const recorded = (): { pid: number; start: string }[] => {
      const file = path.join(base, "pids");
      if (!existsSync(file)) return [];
      return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => ({ pid: Number(l.split(" ")[0]), start: l.split(" ")[1]! }));
    };
    /** Läuft der Prozess noch, und ist es noch derselbe (gleiche Startzeit, kein wiederverwendetes PID)? */
    const running = ({ pid, start }: { pid: number; start: string }) => {
      try {
        return readFileSync(`/proc/${pid}/stat`, "utf8").replace(/.*\) /, "").split(" ")[19] === start;
      } catch {
        return false;
      }
    };
    const until = async (ok: () => boolean, ms = 15_000) => {
      for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 25));
      return ok();
    };
    afterEach(async () => {
      for (const r of recorded()) if (running(r)) process.kill(r.pid, "SIGKILL");
      expect(await until(() => !recorded().some(running), 5000), "Attrappen sind beendet").toBe(true);
    });
    const withStandIns = (idleMs?: number, listMaxMs?: number): SessionFiles => {
      const ssh = new ShSsh({ PATH: `${bin}:${process.env.PATH}` });
      return remoteFiles({
        exec: (command) => ssh.run(sshArgsFor(command), { timeout: 20_000 }),
        spawn: (command) => ssh.spawn(sshArgsFor(command), { timeout: 20_000 }),
        root: async () => root,
        idleMs,
        listMaxMs,
      });
    };
    const realFind = spawnSync("sh", ["-c", "command -v find"], { encoding: "utf8" }).stdout.trim();

    it("beendet tar sofort, wenn der Strom zerstört wird, auch wenn tar hängt", async () => {
      put("a", "a");
      standIn("tar", "exec sleep 30");
      const zip = withStandIns().archive([["a"]]);
      zip.on("error", () => {});
      zip.resume();
      expect(await until(() => recorded().length > 0), "tar ist gestartet").toBe(true);
      const started = Date.now();
      await new Promise<void>((resolve) => {
        zip.once("close", () => resolve());
        zip.destroy();
      });
      expect(Date.now() - started).toBeLessThan(10_000); // ohne den Abbruch wären es 30 s (sleep) bzw. der Leerlauf von ssh
    });

    describe("Obergrenzen für die Antwort der Liste (ein Host, der nie aufhört)", () => {
      beforeEach(() => put("a"));
      const limit = async (files: SessionFiles) => {
        const started = Date.now();
        expect(await code(collect(files.archive([["a"]])))).toBe("tooLarge");
        expect(Date.now() - started).toBeLessThan(10_000);
      };
      const producerGone = async () => expect(await until(() => !recorded().some(running), 5000), "Erzeuger beendet").toBe(true);
      // Ohne Obergrenze ginge der Strom endlos weiter (der Leerlauf greift nicht, solange Daten fließen); die Attrappen
      // enden nur, weil der Server sie beendet.

      it("ein endloser Strom ohne Trennzeichen bricht mit tooLarge ab, der Erzeuger wird beendet", async () => {
        standIn("find", "exec yes aaaaaaaaaaaaaaaa");
        await limit(withStandIns(8000));
        await producerGone();
      });

      it("ein einzelnes Feld von 1 MiB wird abgelehnt, bevor mehr gesammelt wird", async () => {
        writeFileSync(path.join(base, "gross"), Buffer.alloc(1024 * 1024, "a"));
        standIn("find", `exec cat '${path.join(base, "gross")}'`);
        await limit(withStandIns(8000));
      });

      it("zählt auch übersprungene Funde: ein endloser Strom leerer Funde bricht ab", async () => {
        standIn("find", "exec cat /dev/zero"); // lauter leere Felder: jeder Fund wird gezählt, keiner übernommen
        await limit(withStandIns(8000));
        await producerGone();
      });

      it("die Liste hat eine Gesamtfrist als letzte Absicherung", async () => {
        standIn("find", "while :; do printf 'r\\0d\\0%s\\0%s\\0%s\\0' 0 1 x; sleep 0.1; done");
        const started = Date.now();
        expect(await code(collect(withStandIns(8000, 800).archive([["a"]])))).toBe("ioError");
        expect(Date.now() - started).toBeLessThan(10_000);
      });
    });

    describe("Abbruch des Downloads beendet jeden laufenden ssh-Prozess", () => {
      /** Wie viaSh, aber merkt sich jeden gestarteten Prozess und ob er beendet wurde; `onSpawn` läuft vor der Übergabe. */
      function spied(onSpawn: (n: number) => void) {
        const ssh = new ShSsh({ PATH: `${bin}:${process.env.PATH}` });
        const procs: { killed: boolean }[] = [];
        const files = remoteFiles({
          exec: (command) => ssh.run(sshArgsFor(command), { timeout: 20_000 }),
          spawn: (command) => {
            const proc = ssh.spawn(sshArgsFor(command), { timeout: 20_000 });
            const rec = { killed: false };
            const kill = proc.kill.bind(proc);
            proc.kill = () => {
              rec.killed = true;
              kill();
            };
            procs.push(rec);
            onSpawn(procs.length);
            return proc;
          },
          root: async () => root,
        });
        return { files, procs };
      }
      const closed = (zip: ReturnType<SessionFiles["archive"]>) => new Promise<void>((resolve) => zip.once("close", () => resolve()));

      it("während die Liste noch läuft: der Listen-Prozess wird sofort beendet", async () => {
        put("a");
        standIn("find", "exec sleep 30");
        const { files, procs } = spied(() => {});
        const zip = files.archive([["a"]]);
        zip.on("error", () => {});
        zip.resume();
        expect(await until(() => procs.length === 1 && recorded().length === 1), "Liste hängt").toBe(true);
        const started = Date.now();
        const done = closed(zip);
        zip.destroy();
        await done;
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(procs[0]!.killed).toBe(true);
      });

      it("zwischen Liste und tar-Start: ein erst danach gestarteter tar wird sofort beendet", async () => {
        put("a");
        let zip!: ReturnType<SessionFiles["archive"]>;
        const { files, procs } = spied((n) => {
          if (n === 2) zip.destroy(); // der Abbruch trifft ein, während tar gerade startet
        });
        zip = files.archive([["a"]]);
        zip.on("error", () => {});
        zip.resume();
        await closed(zip);
        expect(procs).toHaveLength(2);
        expect(procs[1]!.killed).toBe(true);
      });
    });

    it("ein Baum über der Dateigrenze ergibt tooLarge, sobald die Grenze erreicht ist, auch wenn die Liste danach hängt", async () => {
      mkdirSync(inRoot("d"));
      for (let i = 0; i < 6; i++) put(`d/f${i}`);
      // find liefert alles und bleibt dann hängen: ein Durchlauf bis zum Ende wäre erst nach dem Leerlauf ein ioError
      standIn("find", `${realFind} "$@"; exec sleep 30`);
      const started = Date.now();
      expect(await code(collect(withStandIns(20_000).archive([["d"]], { maxFiles: 5, maxBytes: 1e9 })))).toBe("tooLarge");
      expect(Date.now() - started).toBeLessThan(15_000); // der Leerlauf (20 s) darf nicht abgewartet werden
    });

    it("die Liste darf länger als die Leerlauffrist dauern, solange Daten kommen", async () => {
      mkdirSync(inRoot("d"));
      standIn("find", `printf 'r\\0d\\0%s\\0%s\\0\\0' 0 1
for i in 1 2 3 4 5 6; do
  printf 'r\\0d\\0%s\\0%s\\0%s\\0' 0 1 "s$i"
  sleep 0.5
done`);
      const files = withStandIns(1500); // gesamt 3 s, aber nie 1,5 s ohne Daten
      expect(Object.keys(await zipped(files, [["d"]])).sort()).toEqual(["d/s1/", "d/s2/", "d/s3/", "d/s4/", "d/s5/", "d/s6/"]);
    });

    it("packt viele Ordner (mehrere tar-Läufe zu je 6) und mehr als 500 Dateien in einem Ordner richtig", async () => {
      for (let i = 0; i < 15; i++) {
        mkdirSync(inRoot("d", `f${String(i).padStart(2, "0")}`), { recursive: true });
        put(`d/f${String(i).padStart(2, "0")}/x`, `inhalt ${i}`);
      }
      mkdirSync(inRoot("viel"));
      for (let i = 0; i < 620; i++) put(`viel/n${i}`, `v${i}`);
      const got = await zipped(viaSh(root), [["d"], ["viel"]]);
      expect(Object.keys(got)).toHaveLength(15 + 620);
      for (let i = 0; i < 15; i++) expect(got[`d/f${String(i).padStart(2, "0")}/x`]).toBe(`inhalt ${i}`);
      for (let i = 0; i < 620; i++) expect(got[`viel/n${i}`]).toBe(`v${i}`);
    });

    it("Ordnernamen mit Shell-Sonderzeichen werden nie als Befehl ausgeführt (kein Kanarienvogel entsteht), auch verschachtelt und in mehreren Läufen", async () => {
      const canary = (n: string) => path.join(base, `KANARIE-${n}`);
      const home = path.join(base, "home");
      mkdirSync(home);
      const ssh = new ShSsh({ HOME: home, CA: canary("a"), CB: canary("b"), CC: canary("c"), CD: canary("d"), CE: canary("e") });
      const names = [
        "mit leer",
        ";touch $CA;",
        "$(touch $CB)",
        "`touch $CC`",
        "it's",
        'say "hi"',
        "a&b",
        "a|b",
        "stern*",
        "[a]",
        "-fuehrend",
        "=eq:colon",
        "hinten ",
        "&& touch $CD &&",
        "$CE",
        "${CE}",
      ];
      const expected: Record<string, string> = {};
      for (const [i, n] of names.entries()) {
        mkdirSync(inRoot(n));
        put(`${n}/f`, `inhalt ${i}`);
        expected[`${n}/f`] = `inhalt ${i}`;
      }
      mkdirSync(inRoot("aussen", ";touch $CA;", "innen $(touch $CB)"), { recursive: true });
      put("aussen/;touch $CA;/innen $(touch $CB)/g", "tief");
      expected["aussen/;touch $CA;/innen $(touch $CB)/g"] = "tief";
      const rels = [...names.map((n) => [n]), ["aussen"]]; // 17 Ordner: mehrere tar-Läufe zu je 6
      expect(await zipped(viaSh(root, ssh), rels)).toEqual(expected);
      expect(readdirSync(base).filter((n) => n.startsWith("KANARIE"))).toEqual([]);
      for (const dir of [root, home, process.cwd(), "/"]) expect(readdirSync(dir).filter((n) => /KANARIE|^CANARY/.test(n)), dir).toEqual([]);
    });

    it("ein Programm namens tar im Projekt wird nie ausgeführt, auch nicht bei leerem PATH-Eintrag", async () => {
      const canary = path.join(base, "KANARIE-tar");
      mkdirSync(inRoot("d"));
      put("d/f", "inhalt");
      put("d/tar", `#!/bin/sh\n: > '${canary}'\n`);
      chmodSync(inRoot("d", "tar"), 0o755);
      const ssh = new ShSsh({ PATH: `:${process.env.PATH}` }); // der leere Eintrag steht für den aktuellen Ordner
      expect(Object.keys(await zipped(viaSh(root, ssh), [["d"]])).sort()).toEqual(["d/f", "d/tar"]);
      expect(existsSync(canary)).toBe(false);
    });

    describe("ein aufgelisteter Ordner ändert sich vor dem Packen: genaue Fehler, kein Hängen", () => {
      /** Ein vorgeschaltetes find, das nach der Liste `change` ausführt (vor dem Start von tar). */
      function changeAfterList(change: string): SessionFiles {
        standIn("find", `${realFind} "$@" || exit $?\n${change}\nexit 0`);
        return withStandIns(20_000);
      }
      beforeEach(() => {
        mkdirSync(inRoot("d"));
        put("d/f");
      });

      it("durch eine FIFO ersetzt: notADirectory, schnell", async () => {
        const files = changeAfterList(`rm -r '${inRoot("d")}'; mkfifo '${inRoot("d")}'`);
        const started = Date.now();
        expect(await code(zipped(files, [["d"]]))).toBe("notADirectory");
        expect(Date.now() - started).toBeLessThan(10_000); // ohne die Prüfung blockierte das Öffnen bis zum Leerlauf
      });

      it("gelöscht: notFound", async () => {
        expect(await code(zipped(changeAfterList(`rm -r '${inRoot("d")}'`), [["d"]]))).toBe("notFound");
      });

      it("durch eine Datei ersetzt: notADirectory", async () => {
        expect(await code(zipped(changeAfterList(`rm -r '${inRoot("d")}'; echo x > '${inRoot("d")}'`), [["d"]]))).toBe("notADirectory");
      });

      it.skipIf(process.getuid?.() === 0)("ohne Zugriffsrecht (als Root immer erlaubt, daher übersprungen): ioError, nicht notADirectory", async () => {
        for (const mode of ["000", "400", "100"]) {
          chmodSync(inRoot("d"), 0o700);
          const files = changeAfterList(`chmod ${mode} '${inRoot("d")}'`);
          expect(await code(zipped(files, [["d"]])), mode).toBe("ioError");
          chmodSync(inRoot("d"), 0o700);
        }
      });
    });

    describe("Programme im Projekt werden nie ausgeführt (leerer oder relativer PATH-Eintrag)", () => {
      const planted = (dir: string, names: string[], canary: string) => {
        for (const n of names) {
          writeFileSync(path.join(dir, n), `#!/bin/sh\n: > '${canary}'\nexit 0\n`);
          chmodSync(path.join(dir, n), 0o755);
        }
      };
      it("Positivkontrolle: ein abgelegtes Programm schreibt den Kanarienvogel, wenn es läuft (der Nachweis taugt)", () => {
        const canary = path.join(base, "KANARIE-kontrolle");
        mkdirSync(inRoot("d1"));
        planted(inRoot("d1"), ["stat"], canary);
        expect(existsSync(canary)).toBe(false);
        expect(spawnSync(inRoot("d1", "stat"), []).status).toBe(0);
        expect(existsSync(canary)).toBe(true); // ohne PATH-Bereinigung würde ein wiedereingeführter Fehler genau das auslösen
        rmSync(canary);
        // Und mit leerem PATH-Eintrag und dem Ordner als cwd wird es über den Namen gefunden, wenn nichts bereinigt:
        spawnSync("sh", ["-c", "stat /dev/null >/dev/null 2>&1"], { cwd: inRoot("d1"), env: { PATH: `:${process.env.PATH}` } });
        expect(existsSync(canary)).toBe(true);
      });

      for (const head of [":", ".:", "./:"]) {
        it(`Fehlerpfad im zweiten Ordner (stat) mit PATH=${head}…: notFound, kein Kanarienvogel`, async () => {
          const canary = path.join(base, "KANARIE-stat");
          mkdirSync(inRoot("d1"));
          mkdirSync(inRoot("d2"));
          put("d1/f");
          put("d2/f");
          planted(inRoot("d1"), ["stat", "realpath", "find", "tar", "touch"], canary);
          // Der zweite Ordner verschwindet nach der Liste; das Skript steht dann mit dem Ordner d1 als aktuellem Ordner im Fehlerpfad.
          standIn("find", `${realFind} "$@" || exit $?\nrm -rf '${inRoot("d2")}'\nexit 0`);
          const ssh = new ShSsh({ PATH: `${head}${bin}:${process.env.PATH}` }, inRoot("d1"));
          const files = remoteFiles({
            exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
            spawn: (c) => ssh.spawn(sshArgsFor(c), { timeout: 20_000 }),
            root: async () => root,
          });
          expect(await code(zipped(files, [["d1"], ["d2"]]))).toBe("notFound");
          expect(existsSync(canary)).toBe(false);
        });
      }

      it("kein Skript führt ein Programm aus dem aktuellen Ordner aus (list, stat, read, write, mkdir, rename, remove, archive)", async () => {
        const canary = path.join(base, "KANARIE-alle");
        put("a", "inhalt");
        put("b", "b");
        mkdirSync(inRoot("sub"));
        planted(inRoot("sub"), ["realpath", "stat", "find", "head", "cat", "mv", "ln", "rm", "chmod", "mkdir", "tar", "sleep", "kill", "touch", "sed", "cut"], canary);
        const ssh = new ShSsh({ PATH: `.:${process.env.PATH}` }, inRoot("sub")); // Skripte laufen mit dem Projektordner als cwd
        const f = remoteFiles({
          exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
          spawn: (c) => ssh.spawn(sshArgsFor(c), { timeout: 20_000 }),
          root: async () => root,
        });
        await f.list([]);
        await f.stat(["a"]);
        expect(await text((await f.read(["a"])).stream)).toBe("inhalt");
        await f.write(["neu"], src("n"), opts());
        await f.mkdir(["ordner"]);
        await f.rename(["b"], ["b2"]);
        await f.remove(["b2"]);
        expect(Object.keys(await zipped(f, [["a"], ["sub"]])).sort()).toContain("a");
        expect(existsSync(canary)).toBe(false);
      });
    });

    it("das Öffnen eines Ordners hat eine Frist: eine FIFO an der Stelle beendet das Skript selbst nach der Frist (ioError)", () => {
      // Das Rennen zwischen der Prüfung `-d` und dem Öffnen lässt sich nicht gezielt auslösen. Darum läuft das echte Skript
      // mit abgeschalteter Prüfung gegen eine FIFO an der Stelle des Ordners; so wird der Wächter ausgeführt.
      expect(ARCHIVE_TAR).toContain('if [ ! -d "$DIR" ]; then');
      const script = ARCHIVE_TAR.replace('if [ ! -d "$DIR" ]; then', "if false; then");
      spawnSync("mkfifo", [inRoot("fifo")]);
      const started = Date.now();
      const r = spawnSync("sh", ["-c", script, "sh", root, "1"], { input: "D fifo\nF x\n", timeout: 20_000, encoding: "utf8" });
      expect([49, 2]).toContain(r.status); // 49 über die Falle, in dash 2 (Fehler der Umleitung); beides ist ein ioError
      expect(Date.now() - started).toBeGreaterThanOrEqual(900); // erst die Frist (1 s) beendet das Öffnen
      expect(Date.now() - started).toBeLessThan(10_000);
      // Ohne Wächter bliebe das Skript im Öffnen hängen (hier bis zum Zeitlimit des Tests).
    });

    describe("Wächter beim Öffnen (Frist) stört kein gesundes Skript und bleibt nie zurück", () => {
      const realSleep = spawnSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
      const shellPath = (name: string) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
      /** Ein sleep, das sich aufschreibt; so sieht man, ob je ein Wächter weiterläuft. */
      const recordingSleep = () => standIn("sleep", `exec ${realSleep} "$@"`);
      const settled = async () => {
        // Es darf nichts mehr laufen, und es dürfen keine neuen sleep-Aufrufe mehr dazukommen (ein Wächter ruft alle 0,2 s einen auf).
        expect(await until(() => !recorded().some(running), 5000), "kein sleep läuft mehr").toBe(true);
        const before = recorded().length;
        await new Promise((r) => setTimeout(r, 800));
        expect(recorded().length, "kein Wächter zählt weiter").toBe(before);
        expect(recorded().some(running)).toBe(false);
      };
      const folders = () => {
        for (let i = 1; i <= 7; i++) {
          mkdirSync(inRoot(`d${i}`));
          put(`d${i}/f`, `i${i}`);
        }
        put("d7/slow", "langsam");
      };
      // 6 Ordner, Ende des Laufs, dann ein siebter, dessen tar länger als die Frist (1 s) braucht.
      const input = `${[1, 2, 3, 4, 5, 6].map((i) => `D d${i}\nF f\n`).join("")}T\nD d7\nF f\nF slow\n`;
      const run = (shell: string[], seconds = "1") =>
        spawnSync(shell[0]!, [...shell.slice(1), "-c", ARCHIVE_TAR, "sh", root, seconds], {
          input,
          env: { PATH: `${bin}:${process.env.PATH}`, HOME: base },
          timeout: 60_000,
        });

      for (const [label, shell, count] of [["dash", ["dash"], 4], ["bash", ["bash"], 1], ["bash --posix", ["bash", "--posix"], 1]] as const) {
        it.skipIf(!shellPath(shell[0]))(`ein langer letzter tar-Lauf wird unter ${label} nie vom Wächter beendet`, () => {
          folders();
          writeFileSync(path.join(bin, "tar"), `#!/bin/sh\ncase " $* " in *" ./slow "*) ${realSleep} 1.6;; esac\nexec ${tarPath} "$@"\n`);
          chmodSync(path.join(bin, "tar"), 0o755);
          for (let i = 0; i < count; i++) {
            const r = run([...shell]);
            expect(r.status, `${label}, Durchlauf ${i}: ${String(r.stderr)}`).toBe(0);
            expect(r.stdout.length).toBeGreaterThan(0);
          }
        }, 120_000);
      }

      it("nach einem erfolgreichen Lauf bleibt kein Wächter und kein sleep zurück (Frist 30 s)", async () => {
        folders();
        recordingSleep();
        const r = run(["dash"], "30");
        expect(r.status).toBe(0);
        await settled();
      }, 60_000);

      it("nach vielen Lesevorgängen bleibt kein Wächter von READ zurück", async () => {
        put("a", "inhalt");
        recordingSleep();
        const ssh = new ShSsh({ PATH: `${bin}:${process.env.PATH}` });
        const files = remoteFiles({
          exec: (c) => ssh.run(sshArgsFor(c), { timeout: 20_000 }),
          spawn: (c) => ssh.spawn(sshArgsFor(c), { timeout: 20_000 }),
          root: async () => root,
          openTimeoutSec: 30,
        });
        for (let i = 0; i < 40; i++) expect(await text((await files.read(["a"])).stream)).toBe("inhalt");
        await settled();
      }, 60_000);
    });

    it("ein Verbindungsabbruch (ssh Exit 255) zwischen Liste und tar heißt hostUnreachable, nicht ioError", async () => {
      put("a", "abc");
      expect(await code(zipped(withBrokenTar("head -c 100 /dev/zero; exit 255"), [["a"]]))).toBe("hostUnreachable");
      expect(await code(zipped(withBrokenTar("exit 255"), [["a"]]))).toBe("hostUnreachable");
    });

    it("TAR_OPTIONS und TAPE des Hosts ändern nichts: kein Folgen von Symlinks, keine Ausgabe in eine Datei", async () => {
      writeFileSync(path.join(base, "geheim"), "geheim-geheim");
      put("a", "abcdefghijklm");
      const tape = path.join(base, "tape");
      const ssh = new ShSsh({ TAR_OPTIONS: "-h", TAPE: tape, PATH: `${bin}:${process.env.PATH}` });
      writeFileSync(path.join(bin, "tar"), `#!/bin/sh\nrm '${inRoot("a")}'; ln -s '${path.join(base, "geheim")}' '${inRoot("a")}'\nexec ${tarPath} "$@"\n`);
      chmodSync(path.join(bin, "tar"), 0o755);
      const { err, zip } = await failsWhile(() => {}, viaSh(root, ssh), ["a"]);
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(zip.includes("geheim-geheim")).toBe(false);
      expect(existsSync(tape)).toBe(false);
    });

    it("ein Eintrag mit unerwartetem Namen bricht ab (Reihenfolge allein genügt nicht)", async () => {
      put("a", "aaaa");
      put("b", "bbbb");
      // tar liefert die Dateien vertauscht: gleiche Größen, aber falsche Namen
      writeFileSync(path.join(bin, "tar"), `#!/bin/sh\nexec ${tarPath} -c --no-recursion --format=gnu -b 1 -f - -C '${root}' ./b ./a\n`);
      chmodSync(path.join(bin, "tar"), 0o755);
      const files = viaSh(root, new ShSsh({ PATH: `${bin}:${process.env.PATH}` }));
      expect(await code(zipped(files, [["a"], ["b"]]))).toBe("ioError");
    });

    it("eine nach der Liste geänderte Größe bricht den Strom ab", async () => {
      put("a", "kurz");
      put("b", "b");
      const { files } = withTarHook(`printf 'viel länger' > '${inRoot("a")}'`);
      expect(await code(zipped(files, [["a"], ["b"]]))).toBe("ioError");
      put("a", "kurz");
      const shrink = withTarHook(`: > '${inRoot("a")}'`).files;
      expect(await code(zipped(shrink, [["a"]]))).toBe("ioError");
    });

    it("eine nach der Liste durch einen Symlink nach draußen ersetzte Datei wird nicht gelesen", async () => {
      writeFileSync(path.join(base, "geheim"), "geheim-geheim");
      put("a", "abcdefghijklm"); // gleiche Länge wie das Ziel
      const { files } = withTarHook(`rm '${inRoot("a")}'; ln -s '${path.join(base, "geheim")}' '${inRoot("a")}'`);
      const chunks: Buffer[] = [];
      const err = await (async () => {
        try {
          for await (const c of files.archive([["a"]])) chunks.push(c as Buffer);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toMatchObject({ name: "FilesError", code: "ioError" });
      expect(Buffer.concat(chunks).includes("geheim-geheim")).toBe(false);
    });

    it("eine nach der Liste durch eine FIFO ersetzte Datei blockiert nicht und bricht ab", async () => {
      put("a", "a");
      const { files } = withTarHook(`rm '${inRoot("a")}'; mkfifo '${inRoot("a")}'`);
      expect(await code(zipped(files, [["a"]]))).toBe("ioError");
    });

    it("die Abfragen enthalten keine Ordner- oder Dateinamen aus der Auswahl und Fehler keine Pfade", async () => {
      mkdirSync(inRoot("d"));
      put("d/a");
      const ssh = new ShSsh();
      const err = await collect(viaSh(root, ssh).archive([["d"], ["fehlt"]])).catch((e) => e);
      expect(err).toMatchObject({ code: "notFound" });
      expect(err.message).not.toContain(base);
    });
  });
});

describe.runIf(linux)("remoteFiles: virtuelle Dateien", () => {
  it("meldet einen Fehler statt einer leeren Datei", async () => {
    await expect(viaSh("/proc/sys/kernel").read(["ostype"])).rejects.toMatchObject({ code: "ioError" });
  });
});
