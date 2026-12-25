import { describe, expect, it } from "vitest";
import { DockerError } from "./dockerDriver.js";
import { DEFAULT_TEMPLATES } from "./dockerDefaults.js";
import { DockerJobs, type JobView } from "./dockerJobs.js";
import { FakeDocker } from "./testSupport.js";

const tpl = (id: string) => DEFAULT_TEMPLATES.find((t) => t.id === id)!;
const KEY = "ssh-ed25519 AAAAFAKEKEY app@example.com";

function setup(opts?: ConstructorParameters<typeof DockerJobs>[0]) {
  const jobs = new DockerJobs(opts);
  const driver = new FakeDocker();
  const logs: string[] = [];
  const log = (msg: string, extra?: object) => void logs.push(extra ? `${msg} ${JSON.stringify(extra)}` : msg);
  const start = (template = tpl("client-host"), hostKey = "h1", d: FakeDocker = driver) =>
    jobs.start({ hostKey, template, driver: d, publicKey: async () => KEY, log });
  return { jobs, driver, logs, start };
}

/** Wartet (nur mit Mikrotasks und winzigen Timern), bis der Auftrag fertig oder fehlerhaft ist. */
async function finished(jobs: DockerJobs, hostKey: string, jobId: string): Promise<JobView> {
  for (let i = 0; i < 500; i++) {
    const peek = jobs.peek(hostKey, jobId);
    if (peek && (peek.state === "done" || peek.state === "error")) return jobs.get(hostKey, jobId)!;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error("Auftrag wurde nicht fertig");
}
const idOf = (r: { jobId: string } | { busy: true }) => {
  if (!("jobId" in r)) throw new Error("busy");
  return r.jobId;
};

describe("DockerJobs", () => {
  it("client-host: Ablauf mit Passwort und Schlüssel", async () => {
    const { jobs, driver, start } = setup();
    const id = idOf(start());
    const v = await finished(jobs, "h1", id);
    expect(v.state).toBe("done");
    expect(v.secret).toMatchObject({ user: "pi" });
    expect(v.container?.name).toBe("sh-client-host");
    expect(v.container?.ports).toEqual([{ container: 22, host: expect.any(Number) }]);
    const names = driver.calls.map((c) => c.split(":")[0]);
    expect(names).toEqual(["nameTaken", "build", "run", "hostPorts", "exec", "exec"]);
    expect(driver.inputs[0]).toMatchObject({ argv: ["chpasswd"] });
    expect(driver.inputs[1]).toMatchObject({
      argv: ["sh", "-c", "umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"],
      user: "pi",
      input: KEY + "\n",
    });
    expect(v.lines.length).toBeGreaterThan(0);
  });

  it("pi-os: Passwort nur beim ersten get, nie in calls oder Log", async () => {
    const { jobs, driver, logs, start } = setup();
    const id = idOf(start(tpl("pi-os")));
    const v = await finished(jobs, "h1", id);
    expect(v.state).toBe("done");
    expect(v.secret?.user).toBe("pi");
    const pw = v.secret!.password;
    expect(pw).toHaveLength(20);
    expect(jobs.get("h1", id)?.secret).toBeUndefined();
    expect(driver.inputs[0]).toMatchObject({ argv: ["chpasswd"], input: `pi:${pw}\n` });
    expect(driver.inputs[0]!.user).toBeUndefined();
    expect(driver.calls.join("\n")).not.toContain(pw);
    expect(JSON.stringify(driver.inputs.map((i) => i.argv))).not.toContain(pw);
    expect(logs.join("\n")).not.toContain(pw);
    expect(logs.length).toBeGreaterThan(0);
  });

  it("Passwort-Schritt vor dem Schlüssel-Schritt, wenn beide gesetzt sind", async () => {
    const { jobs, driver, start } = setup();
    const t = { ...tpl("pi-os"), sshKeyUser: "pi" };
    const v = await finished(jobs, "h1", idOf(start(t)));
    expect(v.state).toBe("done");
    expect(driver.inputs.map((i) => i.argv[0])).toEqual(["chpasswd", "sh"]);
    expect(v.secret?.password).toHaveLength(20);
  });

  it("fremder Container mit gleichem Namen: nameTaken, nichts angefasst", async () => {
    const { jobs, driver, start } = setup();
    driver.seed({ name: "sh-client-host" });
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v).toMatchObject({ state: "error", code: "docker.nameTaken" });
    expect(driver.calls.some((c) => /^(build|run|remove)/.test(c))).toBe(false);
  });

  it("exec scheitert: Container wird entfernt", async () => {
    const { jobs, driver, start } = setup();
    driver.failAt = "exec";
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v).toMatchObject({ state: "error", code: "docker.failed" });
    const removes = driver.calls.filter((c) => c.startsWith("remove:"));
    expect(removes).toHaveLength(1);
    expect(driver.containers).toHaveLength(0);
  });

  it("hostPorts scheitert: Container wird entfernt", async () => {
    const { jobs, driver, start } = setup();
    driver.failAt = "hostPorts";
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v.state).toBe("error");
    expect(driver.calls.filter((c) => c.startsWith("remove:"))).toHaveLength(1);
  });

  it("Fehler beim Aufräumen werden nur geloggt, Original-Code bleibt", async () => {
    const { jobs, driver, logs, start } = setup();
    driver.failAt = "exec";
    driver.remove = async () => {
      throw new Error("kaputt");
    };
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v).toMatchObject({ state: "error", code: "docker.failed" });
    expect(logs.join("\n")).toContain("cleanup");
  });

  it("run scheitert: kein remove, Fehler", async () => {
    const { jobs, driver, start } = setup();
    driver.failAt = "run";
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v.state).toBe("error");
    expect(driver.calls.some((c) => c.startsWith("remove"))).toBe(false);
  });

  const imageTpl = { ...tpl("client-host"), source: { kind: "image" as const, image: "debian:12" } };

  it("Image-Vorlage: eigener Pull vor dem Start, Zustand building", async () => {
    const { jobs, driver, start } = setup();
    driver.hold();
    const id = idOf(start(imageTpl));
    for (let i = 0; i < 500 && !driver.calls.includes("pull:debian:12"); i++) await new Promise((r) => setTimeout(r, 1));
    expect(jobs.peek("h1", id)?.state).toBe("building");
    driver.release();
    const v = await finished(jobs, "h1", id);
    expect(v).toMatchObject({ state: "done", lines: ["fake pull of debian:12"] });
    expect(driver.calls.map((c) => c.split(":")[0])).toEqual(["nameTaken", "pull", "run", "hostPorts", "exec", "exec"]);
  });

  it("Pull scheitert: Fehler, weder run noch remove", async () => {
    const { jobs, driver, start } = setup();
    driver.failAt = "pull";
    const v = await finished(jobs, "h1", idOf(start(imageTpl)));
    expect(v).toMatchObject({ state: "error", code: "docker.failed" });
    expect(driver.calls).toEqual(["nameTaken:sh-client-host", "pull:debian:12"]);
  });

  it("dropHost: Aufträge des Hosts sind weg, laufende enden und geben die Sperre frei", async () => {
    const { jobs, driver, start } = setup();
    const other = new FakeDocker();
    const kept = idOf(start(tpl("client-host"), "h2", other));
    await finished(jobs, "h2", kept);
    const old = idOf(start(tpl("pi-os")));
    await finished(jobs, "h1", old);
    driver.hold();
    const id = idOf(start());
    jobs.dropHost("h1");
    expect(jobs.get("h1", old)).toBeUndefined();
    expect(jobs.get("h1", id)).toBeUndefined();
    expect(jobs.get("h2", kept)?.state).toBe("done");
    expect(start()).toEqual({ busy: true });
    driver.release();
    let again = start();
    for (let i = 0; i < 500 && "busy" in again; i++) {
      await new Promise((r) => setTimeout(r, 1));
      again = start();
    }
    expect("jobId" in again).toBe(true);
    expect(driver.containers.map((c) => c.name)).toContain("sh-client-host"); // der verworfene Auftrag lief zu Ende
  });

  it("zweiter start derselben Vorlage und Hosts: busy; andere laufen parallel", async () => {
    const { jobs, driver, start } = setup();
    driver.hold();
    const a = idOf(start());
    expect(start()).toEqual({ busy: true });
    const other = new FakeDocker();
    const b = start(tpl("client-host"), "h2", other);
    expect("jobId" in b).toBe(true);
    const c = start(tpl("pi-os"));
    expect("jobId" in c).toBe(true);
    for (let i = 0; i < 500 && jobs.peek("h1", a)?.state !== "building"; i++) await new Promise((r) => setTimeout(r, 1));
    expect(jobs.peek("h1", a)?.state).toBe("building");
    driver.release();
    await finished(jobs, "h1", a);
    expect(driver.calls.filter((c) => c === "run").length).toBe(2); // client-host + pi-os, je einmal
    // nach Ende wieder startbar (Name ist dann aber belegt)
    const again = start();
    expect("jobId" in again).toBe(true);
  });

  it("get mit falschem hostKey liefert undefined", async () => {
    const { jobs, start } = setup();
    const id = idOf(start());
    await finished(jobs, "h1", id);
    expect(jobs.get("h2", id)).toBeUndefined();
    expect(jobs.get("h1", "gibt-es-nicht")).toBeUndefined();
  });

  it("Auftrag wird nach ttlMs vergessen", async () => {
    let t = 1000;
    const { jobs, start } = setup({ ttlMs: 600_000, now: () => t });
    const id = idOf(start());
    await finished(jobs, "h1", id);
    t += 600_001;
    expect(jobs.get("h1", id)).toBeUndefined();
  });

  it("TTL zählt ab dem Ende: ein Build länger als die TTL verliert Passwort und Auftrag nicht", async () => {
    let t = 1000;
    const { jobs, driver, start } = setup({ ttlMs: 600_000, now: () => t });
    driver.hold();
    const id = idOf(start(tpl("pi-os")));
    await new Promise((r) => setTimeout(r, 5));
    t += 20 * 60_000; // länger als die TTL, der Auftrag läuft noch
    expect(jobs.peek("h1", id)?.state).toBe("building");
    driver.release();
    const v = await finished(jobs, "h1", id);
    expect(v.state).toBe("done");
    expect(v.secret?.password).toHaveLength(20);
    // Ende war erst jetzt: kurz danach ist der Auftrag noch da, nach der TTL ab dem Ende nicht mehr.
    t += 599_000;
    expect(jobs.peek("h1", id)).toBeDefined();
    t += 2_000;
    expect(jobs.get("h1", id)).toBeUndefined();
  });

  it("laufende Aufträge werden nie abgeräumt", async () => {
    let t = 1000;
    const { jobs, driver, start } = setup({ ttlMs: 600_000, now: () => t });
    driver.hold();
    const id = idOf(start());
    await new Promise((r) => setTimeout(r, 5));
    t += 100 * 60_000;
    expect(jobs.get("h1", id)?.state).toBe("building");
    driver.release();
    await finished(jobs, "h1", id);
  });

  it("gescheitertes run: der eigene halb angelegte Container (Marker, Vorlage und Auftrags-Label) wird entfernt", async () => {
    const { jobs, driver, start } = setup();
    const t = tpl("client-host");
    driver.run = async (args) => {
      const jobId = args.find((a) => a.startsWith("com.sessionharbor.job="))!.split("=")[1];
      driver.seed({ name: t.containerName, managed: true, templateId: t.id, jobId, state: "created" });
      throw new DockerError("docker.timeout", "run timeout");
    };
    const v = await finished(jobs, "h1", idOf(start(t)));
    expect(v).toMatchObject({ state: "error", code: "docker.timeout" });
    expect(driver.containers).toHaveLength(0);
    expect(driver.calls.some((c) => c.startsWith("remove:"))).toBe(true);
  });

  it("gescheitertes run: ein Container gleichen Namens ohne unseren Marker oder mit anderer Vorlage bleibt", async () => {
    for (const other of [{ managed: false }, { managed: true, templateId: "andere" }, { managed: true, templateId: "client-host" }, { managed: true, templateId: "client-host", jobId: "anderer-auftrag" }]) {
      const { jobs, driver, start } = setup();
      const t = tpl("client-host");
      driver.run = async () => {
        driver.seed({ name: t.containerName, ...other });
        throw new DockerError("docker.failed", "run failed");
      };
      const v = await finished(jobs, "h1", idOf(start(t)));
      expect(v.state).toBe("error");
      expect(driver.containers).toHaveLength(1);
      expect(driver.calls.some((c) => c.startsWith("remove:"))).toBe(false);
    }
  });

  it("run mit Namenskonflikt: docker.nameTaken und kein Aufräumen, auch bei gleicher Vorlage", async () => {
    const { jobs, driver, start } = setup();
    const t = tpl("client-host");
    driver.run = async () => {
      driver.seed({ name: t.containerName, managed: true, templateId: t.id });
      throw new DockerError("docker.failed", "Conflict. The container name is already in use");
    };
    const v = await finished(jobs, "h1", idOf(start(t)));
    expect(v).toMatchObject({ state: "error", code: "docker.nameTaken" });
    expect(driver.containers).toHaveLength(1);
    expect(driver.calls.some((c) => c.startsWith("remove:"))).toBe(false);
  });

  it("jeder Deploy setzt das Auftrags-Label auf die Auftrags-ID", async () => {
    const { jobs, driver, start } = setup();
    const id = idOf(start());
    await finished(jobs, "h1", id);
    expect((await driver.inspect(driver.containers[0]!.id))?.jobId).toBe(id);
  });

  it("belegter Name vor dem Start bleibt docker.nameTaken und räumt nichts ab", async () => {
    const { jobs, driver, start } = setup();
    driver.seed({ name: tpl("client-host").containerName, managed: true, templateId: "client-host" });
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v).toMatchObject({ state: "error", code: "docker.nameTaken" });
    expect(driver.containers).toHaveLength(1);
  });

  it("lines hält nur die letzten 20 Zeilen", async () => {
    const { jobs, driver, start } = setup();
    driver.build = async (_tag, _df, onLine) => {
      for (let i = 1; i <= 35; i++) onLine(`z${i}`);
    };
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v.lines).toHaveLength(20);
    expect(v.lines[0]).toBe("z16");
    expect(v.lines[19]).toBe("z35");
  });

  it("Build-Warteschlange voll: docker.busy", async () => {
    const { jobs, driver, start } = setup({ maxBuilds: 1 });
    driver.hold();
    // 1 laufender Build + 4 wartende; der sechste scheitert (verschiedene Hosts, damit kein busy je Vorlage greift)
    const ids = [1, 2, 3, 4, 5, 6].map((n) => idOf(start(tpl("client-host"), `h${n}`)));
    const v = await finished(jobs, "h6", ids[5]!);
    expect(v).toMatchObject({ state: "error", code: "docker.busy" });
    expect(driver.calls.filter((c) => c.startsWith("build")).length).toBe(1);
    driver.release();
  });

  it("Fehlercode aus DockerError wird übernommen", async () => {
    const { jobs, driver, start } = setup();
    const { DockerError } = await import("./dockerDriver.js");
    driver.nameTaken = async () => {
      throw new DockerError("docker.unreachable", "weg");
    };
    const v = await finished(jobs, "h1", idOf(start()));
    expect(v).toMatchObject({ state: "error", code: "docker.unreachable" });
  });

  it("Standard: genau zwei Builds gleichzeitig, der dritte wartet", async () => {
    const jobs = new DockerJobs();
    const driver = new FakeDocker();
    const logs: string[] = [];
    const log = (m: string) => void logs.push(m);
    const third = { ...tpl("client-host"), id: "dritte", containerName: "sh-dritte" };
    const list = [tpl("client-host"), tpl("pi-os"), third];
    driver.hold();
    const ids = list.map((template, n) => idOf(jobs.start({ hostKey: `h${n}`, template, driver, publicKey: async () => KEY, log })));
    const builds = () => driver.calls.filter((c) => c.startsWith("build")).length;
    for (let i = 0; i < 500 && builds() < 2; i++) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(builds()).toBe(2);
    driver.release();
    for (const [n, id] of ids.entries()) expect((await finished(jobs, `h${n}`, id)).state).toBe("done");
    expect(builds()).toBe(3);
  });

  it("höchstens 200 Aufträge: ältester beendeter fliegt raus", async () => {
    const { jobs, driver } = setup();
    const t = { ...tpl("client-host"), source: { kind: "image" as const, image: "x:1" }, sshKeyUser: undefined, containerName: "sh-x" };
    const ids: string[] = [];
    for (let n = 0; n < 201; n++) {
      driver.containers = [];
      const id = idOf(jobs.start({ hostKey: `h${n}`, template: t, driver, publicKey: async () => KEY, log: () => {} }));
      ids.push(id);
      await finished(jobs, `h${n}`, id);
    }
    expect(jobs.peek("h0", ids[0]!)).toBeUndefined();
    expect(jobs.peek("h200", ids[200]!)?.state).toBe("done");
    expect(jobs.peek("h1", ids[1]!)?.state).toBe("done");
  });
});
