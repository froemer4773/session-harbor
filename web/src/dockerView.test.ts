import { describe, expect, it } from "vitest";
import type { DockerContainer } from "./dockerApi";
import { canManage, describePorts, sshTarget } from "./dockerView";

const container = (patch: Partial<DockerContainer> = {}): DockerContainer => ({
  id: "a".repeat(64),
  name: "demo",
  image: "demo:latest",
  state: "running",
  status: "Up 2 minutes",
  ports: [
    { container: 22, host: 49152, proto: "tcp", bind: "0.0.0.0" },
    { container: 3100, host: 49153, proto: "tcp", bind: "0.0.0.0" },
  ],
  managed: true,
  templateId: "demo",
  ...patch,
});

const template = { sshPortIndex: 0, ports: [{ containerPort: 22 }, { containerPort: 3100 }] };

describe("sshTarget", () => {
  it("nimmt bei Fremdhosts die Adresse des Hosts und den veröffentlichten Port", () => {
    expect(sshTarget(container(), template, "192.0.2.10")).toEqual({ address: "192.0.2.10", port: 49152 });
  });

  it("nimmt beim Pi (ohne Adresse) 127.0.0.1", () => {
    expect(sshTarget(container(), template, undefined)).toEqual({ address: "127.0.0.1", port: 49152 });
  });

  it("folgt dem Index in den Ports der Vorlage", () => {
    expect(sshTarget(container(), { ...template, sshPortIndex: 1 }, "192.0.2.10")).toEqual({ address: "192.0.2.10", port: 49153 });
  });

  it("liefert nichts, wenn der Port nicht veröffentlicht ist", () => {
    const c = container({ ports: [{ container: 22, proto: "tcp" }] });
    expect(sshTarget(c, template, "192.0.2.10")).toBeUndefined();
  });

  it("liefert nichts ohne Vorlage, ohne Index oder bei unbekanntem Index", () => {
    expect(sshTarget(container(), undefined, "192.0.2.10")).toBeUndefined();
    expect(sshTarget(container(), { ports: template.ports }, "192.0.2.10")).toBeUndefined();
    expect(sshTarget(container(), { sshPortIndex: 5, ports: template.ports }, "192.0.2.10")).toBeUndefined();
  });
});

describe("canManage", () => {
  it("entspricht dem Marker managed", () => {
    expect(canManage(container({ managed: true }))).toBe(true);
    expect(canManage(container({ managed: false }))).toBe(false);
  });
});

describe("describePorts", () => {
  it("zeigt Host- und Containerport", () => {
    expect(describePorts(container())).toBe("49152 → 22, 49153 → 3100");
  });

  it("lässt nicht veröffentlichte Ports weg und liefert bei keinem Port einen leeren Text", () => {
    expect(describePorts(container({ ports: [{ container: 22, proto: "tcp" }] }))).toBe("");
    expect(describePorts(container({ ports: [] }))).toBe("");
  });
});
