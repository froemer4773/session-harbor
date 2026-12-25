// Prüft den echten Docker-Treiber auf dem Pi mit einem Wegwerf-Container (baut ein kleines Image auf Basis von alpine:3
// und das Client-Host-Image; lädt dafür Images aus dem Netz). Startet nur ein Wegwerf-Image, nie den Client-Host.
// Aufruf (nur auf dem Pi, nur mit Freigabe des Betreibers): npm run docker-check -w server
import { makeDockerDriver, localDockerLow, DockerError } from "../dockerDriver.js";
import { buildRunArgs, imageTagOf } from "../dockerRun.js";
import { CLIENT_HOST_DOCKERFILE } from "../dockerDefaults.js";
import type { DockerTemplate } from "../dockerTemplates.js";

const driver = makeDockerDriver(localDockerLow("docker"));
const id = `check-${process.pid}`;
const containerName = `sh-${id}`;
const template: DockerTemplate = {
  id,
  title: "Prüfung",
  containerName,
  source: { kind: "dockerfile", dockerfile: 'FROM alpine:3\nCMD ["sleep","120"]\n' },
  ports: [{ containerPort: 8080, label: "test", bind: "local" }],
  env: [],
  restart: "no",
  extraOptions: "--memory 64m",
};
const tag = imageTagOf(template);
const clientTag = `sessionharbor/check-client-${process.pid}:latest`;

let failures = 0;
const ok = (text: string) => console.log(`OK ${text}`);
const fail = (text: string) => {
  failures++;
  console.log(`FEHLER ${text}`);
};
const expect = (cond: boolean, text: string) => (cond ? ok(text) : fail(text));
async function step(text: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    // Nur Art und Code, nie Ausgaben oder Werte des Containers.
    fail(`${text}: ${e instanceof DockerError ? `${e.code} (${e.message})` : (e as Error).name}`);
  }
}
const quiet = () => {};
const find = async (cid: string) => (await driver.list()).find((c) => c.id === cid);

let containerId: string | undefined;
try {
  // Reste früherer, abgebrochener Läufe (Vorlagen-ID `check-*` mit Marker) wegräumen; echte Container nie anfassen.
  await step("Aufräumen früherer Läufe", async () => {
    for (const c of await driver.list()) {
      if (!c.managed || !c.templateId?.startsWith("check-")) continue;
      await driver.remove(c.id);
      ok(`Aufräumen: Rest ${c.name} eines früheren Laufs entfernt`);
    }
  });

  if (await driver.nameTaken(containerName)) {
    console.log(`FEHLER Containername ${containerName} ist schon belegt, Abbruch ohne Änderung`);
    process.exit(1);
  }

  await step("list", async () => {
    const all = await driver.list();
    // Container echter Vorlagen (Vorlagen-ID ohne Präfix `check-`) sind erwartet und werden ignoriert; fremde bleiben unmarkiert.
    const foreign = all.filter((c) => !c.managed);
    const real = all.filter((c) => c.managed && !c.templateId?.startsWith("check-"));
    expect(
      foreign.every((c) => c.templateId === undefined),
      `list: ${all.length} vorhandene Container (${foreign.length} fremde ohne Marker, ${real.length} verwaltete)`,
    );
    expect(!all.some((c) => c.managed && c.templateId?.startsWith("check-")), "list: keine Reste früherer Prüfläufe");
  });

  await step("build", async () => {
    await driver.build(tag, (template.source as { dockerfile: string }).dockerfile, quiet);
    ok("build: Wegwerf-Image gebaut");
  });

  await step("run", async () => {
    expect(!(await driver.nameTaken(containerName)), "nameTaken: Name vor dem Start frei");
    containerId = await driver.run(buildRunArgs(template));
    expect(/^[0-9a-f]{64}$/.test(containerId), "run: volle Container-ID zurück");
    expect(await driver.nameTaken(containerName), "nameTaken: Name nach dem Start belegt");
  });

  if (containerId) {
    const cid = containerId;
    await step("hostPorts", async () => {
      const ports = await driver.hostPorts(cid);
      const host = ports.get(8080);
      expect(host !== undefined && host > 0, "hostPorts: Port 8080 ist einem Host-Port zugeordnet");
    });
    await step("inspect", async () => {
      const info = await driver.inspect(cid);
      expect(
        !!info && info.managed === true && info.templateId === id && info.id === cid,
        "inspect: verwaltet, Vorlagen-ID und volle ID stimmen",
      );
    });
    await step("list (Marker)", async () => {
      const c = await find(cid);
      expect(!!c && c.managed === true && c.templateId === id, "list: Container als verwaltet mit Vorlagen-ID gelistet");
      expect(!!c && c.state === "running" && c.ports.some((p) => p.container === 8080 && !!p.host), "list: läuft, Port 8080 zugeordnet");
    });
    await step("exec", async () => {
      await driver.exec(cid, ["sh", "-c", 'test "$(cat)" = hello'], { input: "hello\n" });
      ok("exec: Eingabe über stdin kommt an");
      let threw = false;
      try {
        await driver.exec(cid, ["sh", "-c", 'test "$(cat)" = hello'], { input: "falsch\n" });
      } catch (e) {
        threw = e instanceof DockerError;
      }
      expect(threw, "exec: fehlschlagender Befehl wirft DockerError");
    });
    await step("stop", async () => {
      await driver.stop(cid);
      const c = await find(cid);
      expect(!!c && c.state !== "running", "stop: Container läuft nicht mehr");
    });
    await step("restart", async () => {
      await driver.restart(cid);
      const c = await find(cid);
      expect(!!c && c.state === "running", "restart: Container läuft wieder");
    });
    await step("remove", async () => {
      await driver.remove(cid);
      containerId = undefined;
      expect(!(await find(cid)), "remove: Container ist weg");
    });
  }

  await step("removeImage", async () => {
    expect(await driver.removeImage(tag), "removeImage: Wegwerf-Image entfernt");
  });

  await step("Aufräumen geprüft", async () => {
    const left = (await driver.list()).filter((c) => c.templateId === id || c.name === containerName);
    expect(left.length === 0, "list: kein Container der Prüfung bleibt zurück");
  });

  await step("build (Client-Host)", async () => {
    await driver.build(clientTag, CLIENT_HOST_DOCKERFILE, quiet);
    ok("build: Client-Host-Image gebaut (wird nicht gestartet)");
  });
} finally {
  // Aufräumen, was noch da ist; Fehler hier sind nur Hinweise.
  if (containerId) await driver.remove(containerId).catch(() => fail("Aufräumen: Container konnte nicht entfernt werden"));
  for (const t of [tag, clientTag]) await driver.removeImage(t).catch(() => {});
}
if (failures > 0) {
  console.log(`FEHLER ${failures} Prüfung(en) fehlgeschlagen`);
  process.exit(1);
}
console.log("OK alle Prüfungen bestanden");
