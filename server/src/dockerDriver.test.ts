import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DockerError, isContainerId, localDockerLow, makeDockerDriver, parsePortLine, parsePs, sshDockerLow, LIST_FORMAT, INSPECT_FORMAT,
} from "./dockerDriver.js";
import { FakeDocker, FakeDockerLow } from "./testSupport.js";

const ID1 = "a".repeat(64);
const ID2 = "b".repeat(64);
const row = (...f: string[]) => f.join("\t");

describe("parsePortLine", () => {
  it("fasst IPv4- und IPv6-Eintrag derselben Abbildung zusammen", () => {
    expect(parsePortLine("0.0.0.0:32768->22/tcp, :::32768->22/tcp, 3100/tcp")).toEqual([
      { container: 22, host: 32768, proto: "tcp", bind: "0.0.0.0" },
      { container: 3100, proto: "tcp" },
    ]);
  });
  it("kennt die eckige IPv6-Schreibweise und behält einen reinen IPv6-Eintrag", () => {
    expect(parsePortLine("[::]:8080->80/tcp")).toEqual([{ container: 80, host: 8080, proto: "tcp", bind: "::" }]);
  });
  it("ignoriert Unsinn und leere Eingaben", () => {
    expect(parsePortLine("")).toEqual([]);
    expect(parsePortLine("x, 99999/tcp")).toEqual([]);
  });
  it("löst gleich lange Bereiche in einzelne Zuordnungen auf", () => {
    expect(parsePortLine("0.0.0.0:8000-8002->8000-8002/tcp, :::8000-8002->8000-8002/tcp")).toEqual([
      { container: 8000, host: 8000, proto: "tcp", bind: "0.0.0.0" },
      { container: 8001, host: 8001, proto: "tcp", bind: "0.0.0.0" },
      { container: 8002, host: 8002, proto: "tcp", bind: "0.0.0.0" },
    ]);
    expect(parsePortLine("0.0.0.0:32000-32001->80-81/tcp")).toEqual([
      { container: 80, host: 32000, proto: "tcp", bind: "0.0.0.0" },
      { container: 81, host: 32001, proto: "tcp", bind: "0.0.0.0" },
    ]);
    expect(parsePortLine("5000-5001/tcp")).toEqual([{ container: 5000, proto: "tcp" }, { container: 5001, proto: "tcp" }]);
  });
  it("verwirft ungleich lange, umgekehrte und zu große Bereiche", () => {
    expect(parsePortLine("0.0.0.0:8000-8002->80-81/tcp")).toEqual([]);
    expect(parsePortLine("0.0.0.0:8002-8000->8002-8000/tcp")).toEqual([]);
    expect(parsePortLine("0.0.0.0:1000-1200->1000-1200/tcp")).toEqual([]);
  });
  it("bleibt bei langen Eingaben schnell", () => {
    const t = Date.now();
    parsePortLine("0.0.0.0:".repeat(50000) + ">");
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe("parsePs", () => {
  const managed = row(ID1, "sh-pi-os", "sessionharbor/pi-os:latest", "running", "Up 2 minutes", "0.0.0.0:32768->22/tcp, :::32768->22/tcp, 3100/tcp", "true", "pi-os");
  const foreign = row(ID2, "web", "nginx@sha256:" + "c".repeat(64), "exited", "Exited (0) 1 hour ago", "", "", "");

  it("liest verwaltete und fremde Container", () => {
    const list = parsePs(`${managed}\n${foreign}\n`);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: ID1, name: "sh-pi-os", state: "running", managed: true, templateId: "pi-os" });
    expect(list[0]!.ports).toEqual([
      { container: 22, host: 32768, proto: "tcp", bind: "0.0.0.0" },
      { container: 3100, proto: "tcp" },
    ]);
    expect(list[1]).toMatchObject({ id: ID2, managed: false, ports: [] });
    expect(list[1]!.templateId).toBeUndefined();
    expect(list[1]!.image).toContain("@sha256:");
  });
  it("behält Anführungszeichen im Namen als Text", () => {
    const [c] = parsePs(row(ID1, `a"b'c`, "img", "running", "Up", "", "", ""));
    expect(c!.name).toBe(`a"b'c`);
  });
  it("überspringt Zeilen mit falscher Feldzahl oder ungültiger ID", () => {
    expect(parsePs(`${row(ID1, "x", "img")}\n${row("zz", "x", "img", "running", "Up", "", "", "")}\n${foreign}`)).toHaveLength(1);
  });
  it("kürzt Name und Image auf 200 Zeichen", () => {
    const [c] = parsePs(row(ID1, "n".repeat(500), "i".repeat(500), "running", "Up", "", "", ""));
    expect(c!.name).toHaveLength(200);
    expect(c!.image).toHaveLength(200);
  });
});

describe("makeDockerDriver", () => {
  it("list ruft genau das Format auf (Go-Vorlage mit literalem \\t)", async () => {
    const low = new FakeDockerLow();
    low.result = { stdout: "", stderr: "", code: 0 };
    await makeDockerDriver(low).list();
    expect(low.runs[0]!.args).toEqual(["ps", "-a", "--no-trunc", "--format", LIST_FORMAT]);
    expect(LIST_FORMAT).toBe(
      '{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Label "com.sessionharbor.managed"}}\\t{{.Label "com.sessionharbor.template"}}',
    );
    expect(low.runs[0]!.timeout).toBe(30_000);
  });

  it("inspect-Format trennt die Felder mit {{\"\\t\"}}, nie mit rohem \\t", async () => {
    // docker inspect expandiert ein rohes `\t` nicht (nur docker ps): die Vorlage muss den Tabulator selbst erzeugen.
    expect(INSPECT_FORMAT).toBe(
      '{{.Id}}{{"\\t"}}{{index .Config.Labels "com.sessionharbor.managed"}}{{"\\t"}}{{index .Config.Labels "com.sessionharbor.template"}}{{"\\t"}}{{index .Config.Labels "com.sessionharbor.job"}}{{"\\t"}}{{.Config.Image}}',
    );
    expect(INSPECT_FORMAT.replace(/\{\{"\\t"\}\}/g, "")).not.toContain("\\t");
  });

  it("inspect liest Labels und Image, unbekannt ergibt undefined", async () => {
    const low = new FakeDockerLow();
    low.result = { stdout: `${ID1}\ttrue\tpi-os\tjob-1\tsessionharbor/pi-os:latest\n`, stderr: "", code: 0 };
    const d = makeDockerDriver(low);
    // Kurze ID hinein, volle ID heraus.
    expect(await d.inspect(ID1.slice(0, 12))).toEqual({ id: ID1, managed: true, templateId: "pi-os", jobId: "job-1", image: "sessionharbor/pi-os:latest" });
    expect(low.runs[0]!.args).toEqual(["inspect", "--type", "container", "--format", INSPECT_FORMAT, ID1.slice(0, 12)]);
    // Ausgabe mit literalem Backslash-t (so antwortete docker auf das alte Format) wird abgelehnt.
    low.result = { stdout: `${ID1}\\ttrue\\tpi-os\\tj\\timg\n`, stderr: "", code: 0 };
    await expect(d.inspect(ID1)).rejects.toMatchObject({ code: "docker.failed" });
    low.result = { stdout: "", stderr: "Error response from daemon: No such container: x", code: 1 }; // auch bei der ID eines Images
    expect(await d.inspect(ID1)).toBeUndefined();
    low.result = { stdout: "keine-id\ttrue\tx\tj\ty\n", stderr: "", code: 0 };
    await expect(d.inspect(ID1)).rejects.toMatchObject({ code: "docker.failed" });
    low.result = { stdout: "", stderr: "permission denied", code: 1 };
    await expect(d.inspect(ID1)).rejects.toMatchObject({ code: "docker.failed" });
    await expect(d.inspect("-rf")).rejects.toBeInstanceOf(DockerError);
  });

  it("nameTaken filtert exakt auf den Namen", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    low.result = { stdout: `${ID1}\n`, stderr: "", code: 0 };
    expect(await d.nameTaken("sh-pi-os")).toBe(true);
    expect(low.runs[0]!.args).toEqual(["ps", "-a", "--filter", "name=^/sh-pi-os$", "--format", "{{.ID}}"]);
    low.result = { stdout: "", stderr: "", code: 0 };
    expect(await d.nameTaken("sh-pi-os")).toBe(false);
    await expect(d.nameTaken("a,b")).rejects.toBeInstanceOf(DockerError);
  });

  it("build schreibt den Dockerfile auf stdin und meldet jede Zeile", async () => {
    const low = new FakeDockerLow();
    low.spawnResult = { stdout: "Step 1\r\nStep 2\nlast", stderr: "warn: x\n", code: 0 };
    const lines: string[] = [];
    await makeDockerDriver(low).build("sessionharbor/pi-os:latest", "FROM debian\n", (l) => lines.push(l));
    expect(low.spawns[0]!.args).toEqual(["build", "-t", "sessionharbor/pi-os:latest", "-"]);
    expect(low.spawns[0]!.stdin).toBe("FROM debian\n");
    expect(low.spawns[0]!.timeout).toBe(15 * 60_000);
    expect(low.spawns[0]!.mergeStderr).toBe(true);
    expect(lines).toEqual(["Step 1", "Step 2", "last", "warn: x"]);
  });

  it("build meldet Fehler mit dem Code", async () => {
    const low = new FakeDockerLow();
    low.spawnResult = { stdout: "", stderr: "boom\nzweite", code: 1 };
    await expect(makeDockerDriver(low).build("t:1", "FROM x", () => {})).rejects.toMatchObject({ code: "docker.failed", message: "zweite" });
  });

  it("build meldet Zeilen live, auch CR-only-Fortschritt, ohne auf das Prozessende zu warten", async () => {
    const low = new FakeDockerLow();
    const out = new PassThrough();
    let finish!: (c: number) => void;
    low.live = { stdout: out, exit: new Promise<number>((r) => (finish = r)) };
    const lines: string[] = [];
    const done = makeDockerDriver(low).build("t:1", "FROM x", (l) => lines.push(l));
    out.write("#1 fortschritt 10%\r#1 fortschritt 50%\rfertig\n");
    await new Promise((r) => setTimeout(r, 20));
    expect(lines).toEqual(["#1 fortschritt 10%", "#1 fortschritt 50%", "fertig"]);
    out.end();
    finish(0);
    await done;
  });

  it("pull: genaue Argumente, Zeitlimit wie build, Zeilen live, Fehlercode", async () => {
    const low = new FakeDockerLow();
    const out = new PassThrough();
    let finish!: (c: number) => void;
    low.live = { stdout: out, exit: new Promise<number>((r) => (finish = r)) };
    const lines: string[] = [];
    const image = "registry.example.com:5000/Team/app:1@sha256:abc";
    const done = makeDockerDriver(low).pull(image, (l) => lines.push(l));
    expect(low.spawns[0]).toMatchObject({ args: ["pull", image], timeout: 15 * 60_000, mergeStderr: true });
    out.write("Pulling fs layer\n");
    await new Promise((r) => setTimeout(r, 20));
    expect(lines).toEqual(["Pulling fs layer"]);
    out.end();
    finish(0);
    await done;
    low.live = undefined;
    low.spawnResult = { stdout: "", stderr: "manifest unknown", code: 1 };
    await expect(makeDockerDriver(low).pull("x:1", () => {})).rejects.toMatchObject({ code: "docker.failed" });
  });

  it("pull lehnt ungültige Namen ab, bevor docker aufgerufen wird", async () => {
    const low = new FakeDockerLow();
    for (const bad of ["", "-a", "--all-tags", "a b", "a\nb", "x".repeat(201)]) {
      await expect(makeDockerDriver(low).pull(bad, () => {})).rejects.toMatchObject({ code: "docker.failed" });
    }
    expect(low.spawns).toEqual([]);
  });

  it("build und removeImage lehnen ungültige Tags ab, bevor docker aufgerufen wird", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    for (const bad of ["-f", "", "a b", "Upper:1", "x".repeat(200)]) {
      await expect(d.build(bad, "FROM x", () => {})).rejects.toMatchObject({ code: "docker.failed" });
      await expect(d.removeImage(bad)).rejects.toMatchObject({ code: "docker.failed" });
    }
    expect(low.runs).toEqual([]);
    expect(low.spawns).toEqual([]);
  });

  it("stop, restart und remove lehnen ungültige IDs ab, ohne docker aufzurufen", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    for (const f of [d.stop, d.restart, d.remove]) await expect(f("-f")).rejects.toMatchObject({ code: "docker.failed" });
    expect(low.runs).toEqual([]);
  });

  it("nameTaken maskiert den Punkt im Filter", async () => {
    const low = new FakeDockerLow();
    await makeDockerDriver(low).nameTaken("a.b");
    expect(low.runs[0]!.args).toContain("name=^/a\\.b$");
  });

  it("Fehlercodes: 255 unreachable, null timeout, sonst failed; Meldung = erste Zeile, höchstens 200 Zeichen", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    low.result = { stdout: "", stderr: "ssh: connect failed", code: 255 };
    await expect(d.stop(ID1)).rejects.toMatchObject({ name: "DockerError", code: "docker.unreachable" });
    low.result = { stdout: "", stderr: "", code: null };
    await expect(d.stop(ID1)).rejects.toMatchObject({ code: "docker.timeout" });
    low.result = { stdout: "", stderr: "x".repeat(500) + "\nzweite Zeile", code: 1 };
    const err = await d.stop(ID1).catch((e: DockerError) => e);
    expect(err).toBeInstanceOf(DockerError);
    expect((err as DockerError).code).toBe("docker.failed");
    expect((err as DockerError).message).toHaveLength(200);
    expect((err as DockerError).message).not.toContain("zweite");
  });

  it("exec mit user und input: Argumente und stdin getrennt", async () => {
    const low = new FakeDockerLow();
    await makeDockerDriver(low).exec(ID1, ["chpasswd"], { user: "pi", input: "pi:geheim\n" });
    expect(low.runs[0]!.args).toEqual(["exec", "-i", "-u", "pi", ID1, "chpasswd"]);
    expect(low.runs[0]!.input).toBe("pi:geheim\n");
    expect(low.runs[0]!.args.join(" ")).not.toContain("geheim");
    await makeDockerDriver(low).exec(ID1, ["true"]);
    expect(low.runs[1]!.args).toEqual(["exec", "-i", ID1, "true"]);
    await expect(makeDockerDriver(low).exec(ID1, ["true"], { user: "-x" })).rejects.toBeInstanceOf(DockerError);
  });

  it("run gibt die ID zurück, stop, restart, remove und hostPorts nutzen die ID", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    low.result = { stdout: `${ID1}\n`, stderr: "", code: 0 };
    expect(await d.run(["run", "-d", "img"])).toBe(ID1);
    expect(low.runs[0]!.args).toEqual(["run", "-d", "img"]);
    low.result = { stdout: "", stderr: "", code: 0 };
    await d.stop(ID1);
    await d.restart(ID1);
    await d.remove(ID1);
    expect(low.runs.slice(1).map((r) => r.args)).toEqual([["stop", ID1], ["restart", ID1], ["rm", "-f", ID1]]);
    low.result = { stdout: "22/tcp -> 0.0.0.0:32768\n22/tcp -> [::]:32768\n3100/tcp -> 127.0.0.1:32769\n", stderr: "", code: 0 };
    expect([...(await d.hostPorts(ID1))]).toEqual([[22, 32768], [3100, 32769]]);
    expect(low.runs.at(-1)!.args).toEqual(["port", ID1]);
    low.result = { stdout: "keine id", stderr: "", code: 0 };
    await expect(d.run(["run", "x"])).rejects.toMatchObject({ code: "docker.failed" });
  });

  it("removeImage gibt bei Exit 1 false zurück, ohne zu werfen", async () => {
    const low = new FakeDockerLow();
    const d = makeDockerDriver(low);
    low.result = { stdout: "", stderr: "conflict: image is being used", code: 1 };
    expect(await d.removeImage("t:1")).toBe(false);
    low.result = { stdout: "", stderr: "Error: No such image: t:1", code: 1 };
    expect(await d.removeImage("t:1")).toBe(false);
    low.result = { stdout: "", stderr: "permission denied", code: 1 };
    await expect(d.removeImage("t:1")).rejects.toMatchObject({ code: "docker.failed" });
    expect(low.runs[0]!.args).toEqual(["rmi", "t:1"]);
    low.result = { stdout: "", stderr: "", code: 0 };
    expect(await d.removeImage("t:1")).toBe(true);
    low.result = { stdout: "", stderr: "", code: 255 };
    await expect(d.removeImage("t:1")).rejects.toMatchObject({ code: "docker.unreachable" });
  });
});

describe("build/pull: absolute Frist", () => {
  afterEach(() => vi.useRealTimers());
  it("beendet den Prozess nach 15 Minuten trotz laufender Ausgabe und meldet docker.timeout", async () => {
    vi.useFakeTimers();
    const low = new FakeDockerLow();
    const out = new PassThrough();
    let finish!: (c: number | null) => void;
    let killed = 0;
    low.live = {
      stdout: out,
      exit: new Promise<number | null>((r) => (finish = r)),
      onKill: () => {
        killed++;
        out.end();
        finish(null);
      },
    };
    const done = makeDockerDriver(low).build("t:1", "FROM x", () => {});
    const result = done.then(() => "ok", (e: unknown) => e);
    // Alle 5 Minuten Ausgabe: die Leerlauffrist des Transports würde nie ablaufen.
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      out.write("noch dabei\n");
    }
    expect(killed).toBe(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    expect(killed).toBe(1);
    expect(await result).toMatchObject({ code: "docker.timeout" });
  });
  it("räumt die Frist nach dem Prozessende auf", async () => {
    vi.useFakeTimers();
    const low = new FakeDockerLow();
    low.spawnResult = { stdout: "ok\n", stderr: "", code: 0 };
    await makeDockerDriver(low).build("t:1", "FROM x", () => {});
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("sshDockerLow", () => {
  it("setzt den Befehl mit shq zusammen und reicht input und Zeitlimit durch", async () => {
    const calls: { command: string; input?: string; timeout?: number }[] = [];
    const low = sshDockerLow(
      async (command, input, timeout) => {
        calls.push({ command, input, timeout });
        return { stdout: "", stderr: "", code: 0 };
      },
      () => { throw new Error("nicht erwartet"); },
    );
    await low.run(["exec", "-i", "a b"], { input: "geheim\n", timeout: 1234 });
    expect(calls[0]).toEqual({ command: "docker 'exec' '-i' 'a b'", input: "geheim\n", timeout: 1234 });
    await low.run(["run", "-e", "X=it's"], { timeout: 1 });
    expect(calls[1]!.command).toBe(`docker 'run' '-e' 'X=it'\\''s'`);
    expect(calls[1]!.input).toBeUndefined();
  });
  it("spawn nutzt denselben Befehl", () => {
    const seen: [string, number][] = [];
    const low = sshDockerLow(async () => ({ stdout: "", stderr: "", code: 0 }), (c, t) => {
      seen.push([c, t]);
      return {} as never;
    });
    low.spawn(["build", "-t", "t:1", "-"], { timeout: 99 });
    low.spawn(["build", "-t", "t:1", "-"], { timeout: 99, mergeStderr: true });
    expect(seen).toEqual([["docker 'build' '-t' 't:1' '-'", 99], ["docker 'build' '-t' 't:1' '-' 2>&1", 99]]);
  });
});

describe("localDockerLow", () => {
  it("meldet ein fehlendes Programm als Code 255, ohne zu werfen", async () => {
    const low = localDockerLow("/nonexistent/docker-binary");
    expect((await low.run(["ps"], { timeout: 5000 })).code).toBe(255);
  });
});

describe.skipIf(process.platform === "win32")("localDockerLow mit Systemprogrammen (kein Docker)", () => {
  it("zu viel Ausgabe ergibt failed statt timeout", async () => {
    const r = await localDockerLow("/usr/bin/yes").run([], { timeout: 10_000 });
    expect(r.code).toBe(1);
  });
  it("mergeStderr liefert stdout und stderr im selben Strom", async () => {
    const p = localDockerLow("/bin/sh").spawn(["-c", "echo aus; echo fehler >&2"], { timeout: 5000, mergeStderr: true });
    let text = "";
    p.stdout.on("data", (c) => (text += c));
    const ended = new Promise((r) => p.stdout.once("end", r));
    expect(await p.exit).toBe(0);
    await ended;
    expect(text.split("\n").filter(Boolean).sort()).toEqual(["aus", "fehler"]);
  });
});

describe("isContainerId", () => {
  it("erlaubt 12 bis 64 Hex-Zeichen", () => {
    expect(isContainerId("abc123def456")).toBe(true);
    expect(isContainerId(ID1)).toBe(true);
    for (const bad of ["abc", "ABC123DEF456", "g".repeat(12), "a".repeat(65), "-rf000000000", ""]) expect(isContainerId(bad)).toBe(false);
  });
});

describe("FakeDocker", () => {
  it("run legt einen verwalteten Container an, den list und inspect sehen", async () => {
    const d = new FakeDocker();
    d.seed({ name: "fremd" });
    const id = await d.run(["run", "-d", "--name", "sh-pi-os", "--label", "com.sessionharbor.managed=true", "--label", "com.sessionharbor.template=pi-os", "-p", "22", "-p", "127.0.0.1::3100", "img:1"]);
    expect(isContainerId(id)).toBe(true);
    const list = await d.list();
    expect(list.map((c) => [c.name, c.managed])).toEqual([["fremd", false], ["sh-pi-os", true]]);
    expect(await d.inspect(id)).toEqual({ id, managed: true, templateId: "pi-os", image: "img:1" });
    const ports = await d.hostPorts(id);
    expect([...ports.keys()]).toEqual([22, 3100]);
    expect(await d.nameTaken("sh-pi-os")).toBe(true);
    expect(d.calls).toContain(`hostPorts:${id}`);
    await d.exec(id, ["chpasswd"], { input: "x" });
    expect(d.inputs).toEqual([{ id, argv: ["chpasswd"], user: undefined, input: "x" }]);
    await d.stop(id);
    expect((await d.list())[1]!.state).toBe("exited");
    await d.remove(id);
    expect(await d.nameTaken("sh-pi-os")).toBe(false);
  });
  it("failAt lässt genau diese Methode scheitern", async () => {
    const d = new FakeDocker();
    d.failAt = "build";
    await expect(d.build("t:1", "FROM x", () => {})).rejects.toMatchObject({ code: "docker.failed" });
  });
});
