import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openDb } from "./db.js";
import { CLIENT_HOST_DOCKERFILE, DEFAULT_TEMPLATES, PI_OS_DOCKERFILE } from "./dockerDefaults.js";
import { cleanTemplates, hasStoredTemplates, loadTemplates, resetTemplates, saveTemplates, type DockerTemplate } from "./dockerTemplates.js";

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const base = (): DockerTemplate => ({
  id: "t1",
  title: "Test",
  containerName: "sh-test",
  source: { kind: "image", image: "debian:bookworm" },
  ports: [{ containerPort: 22, label: "SSH", bind: "all" }],
  env: [],
  restart: "no",
  extraOptions: "",
});
const fails = (v: unknown) => expect(cleanTemplates(v)).toHaveProperty("error");

describe("Docker-Vorlagen", () => {
  it("Standardvorlagen sind gültig", () => {
    const r = cleanTemplates(DEFAULT_TEMPLATES);
    expect(Array.isArray(r)).toBe(true);
    expect((r as DockerTemplate[]).map((t) => t.id)).toEqual(["pi-os", "client-host", "server-os"]);
  });
  it("Konstanten gleich den Dateien unter test/docker", () => {
    expect(readFileSync(root("test/docker/pi-os.Dockerfile"), "utf8")).toBe(PI_OS_DOCKERFILE);
    expect(readFileSync(root("test/docker/client-host.Dockerfile"), "utf8")).toBe(CLIENT_HOST_DOCKERFILE);
  });
  it("pi-os: Ports 22 und 3100 mit bind all, passwordUser und sshKeyUser pi, privilegiert per extraOptions", () => {
    const t = DEFAULT_TEMPLATES[0]!;
    expect(t.ports).toEqual([
      { containerPort: 22, label: "SSH", bind: "all" },
      { containerPort: 3100, label: "SessionHarbor", bind: "all" },
    ]);
    expect(t.passwordUser).toBe("pi");
    expect(t.sshKeyUser).toBe("pi");
    for (const o of ["--privileged", "--cgroupns=host", "--tmpfs /run"]) expect(t.extraOptions).toContain(o);
  });
  it("client-host: Port 22, sshKeyUser und passwordUser pi", () => {
    const t = DEFAULT_TEMPLATES[1]!;
    expect(t.ports).toEqual([{ containerPort: 22, label: "SSH", bind: "all" }]);
    expect(t.sshKeyUser).toBe("pi");
    expect(t.passwordUser).toBe("pi");
  });
  it("server-os: wie pi-os, aber nur Port 22 (ohne 3100), Passwort und Schlüssel", () => {
    const t = DEFAULT_TEMPLATES[2]!;
    const piOs = DEFAULT_TEMPLATES[0]!;
    expect(t.ports).toEqual([{ containerPort: 22, label: "SSH", bind: "all" }]);
    expect(t.source).toEqual(piOs.source);
    expect(t.extraOptions).toBe(piOs.extraOptions);
    expect(t.passwordUser).toBe("pi");
    expect(t.sshKeyUser).toBe("pi");
    expect(t.containerName).not.toBe(piOs.containerName);
  });
  it("gültige Vorlage mit Image wird übernommen", () => {
    expect(cleanTemplates([base()])).toEqual([base()]);
  });
  it("lehnt doppelte id ab", () => fails([base(), base()]));
  it("lehnt id mit Großbuchstaben ab", () => fails([{ ...base(), id: "Abc" }]));
  it("lehnt Image mit führendem Bindestrich ab", () =>
    fails([{ ...base(), source: { kind: "image", image: "-evil" } }]));
  it("lehnt Dockerfile ohne FROM ab", () =>
    fails([{ ...base(), source: { kind: "dockerfile", dockerfile: "RUN true" } }]));
  it("lehnt Dockerfile mit NUL ab", () =>
    fails([{ ...base(), source: { kind: "dockerfile", dockerfile: "FROM x\0" } }]));
  it("lehnt 21 Vorlagen ab", () =>
    fails(Array.from({ length: 21 }, (_, i) => ({ ...base(), id: `t${i}`, containerName: `c${i}` }))));
  it("lehnt 11 Ports ab", () =>
    fails([{ ...base(), ports: Array.from({ length: 11 }, (_, i) => ({ containerPort: 1000 + i, label: "x", bind: "all" })) }]));
  it("lehnt containerPort 0 und 65536 ab", () => {
    fails([{ ...base(), ports: [{ containerPort: 0, label: "x", bind: "all" }] }]);
    fails([{ ...base(), ports: [{ containerPort: 65536, label: "x", bind: "all" }] }]);
  });
  it("lehnt Env-Name 1X ab", () => fails([{ ...base(), env: [{ name: "1X", value: "a" }] }]));
  it("lehnt sshPortIndex außerhalb der Ports ab", () => fails([{ ...base(), sshPortIndex: 1 }]));
  it("lehnt passwordUser Root ab", () => fails([{ ...base(), passwordUser: "Root" }]));
  it("lehnt zu lange extraOptions und Titel mit Steuerzeichen ab", () => {
    fails([{ ...base(), extraOptions: "x".repeat(1001) }]);
    fails([{ ...base(), title: "a\nb" }]);
    fails([{ ...base(), title: "" }]);
  });
  it("lehnt Nicht-Listen ab", () => fails({}));

  it("load/save/reset", () => {
    const db = openDb(":memory:");
    expect(loadTemplates(db)).toEqual(DEFAULT_TEMPLATES);
    saveTemplates(db, [base()]);
    expect(loadTemplates(db)).toEqual([base()]);
    db.prepare("UPDATE settings SET value = '{kaputt' WHERE key = 'docker_templates'").run();
    expect(loadTemplates(db)).toEqual(DEFAULT_TEMPLATES);
    saveTemplates(db, [base()]);
    resetTemplates(db);
    expect(loadTemplates(db)).toEqual(DEFAULT_TEMPLATES);
  });

  it("hasStoredTemplates: nur bei einer gültigen eigenen Liste, auch wenn sie leer ist", () => {
    const db = openDb(":memory:");
    expect(hasStoredTemplates(db)).toBe(false);
    saveTemplates(db, []);
    expect(hasStoredTemplates(db)).toBe(true);
    db.prepare("UPDATE settings SET value = '{kaputt' WHERE key = 'docker_templates'").run();
    expect(hasStoredTemplates(db)).toBe(false);
    resetTemplates(db);
    expect(hasStoredTemplates(db)).toBe(false);
  });
});
