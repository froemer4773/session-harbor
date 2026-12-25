import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES } from "./dockerDefaults.js";
import { parseExtraOptions } from "./dockerOptions.js";
import type { DockerTemplate } from "./dockerTemplates.js";
import { buildRunArgs, generatePassword, imageTagOf, JOB_LABEL, MANAGED_LABEL, previewCommand, TEMPLATE_LABEL } from "./dockerRun.js";

const piOs = DEFAULT_TEMPLATES.find((t) => t.id === "pi-os")!;
const extra = (t: DockerTemplate) => {
  const r = parseExtraOptions(t.extraOptions);
  if (!r.ok) throw new Error("Vorlage ungültig");
  return r.args;
};

describe("docker run-Argumente", () => {
  it("Auftrags-Label: nur mit Auftrags-ID, in der Vorschau als Platzhalter, nicht per Option setzbar", () => {
    expect(buildRunArgs(piOs)).not.toContain(`${JOB_LABEL}=x`);
    const a = buildRunArgs(piOs, "11111111-2222-3333-4444-555555555555");
    expect(a).toContain(`${JOB_LABEL}=11111111-2222-3333-4444-555555555555`);
    expect(previewCommand(piOs).command).toContain(`${JOB_LABEL}=JOB-ID`);
    expect(() => buildRunArgs({ ...piOs, extraOptions: `--label ${JOB_LABEL}=x` }, "j")).toThrow();
    expect(() => buildRunArgs({ ...piOs, extraOptions: `-l ${JOB_LABEL}=x` }, "j")).toThrow();
  });

  it("baut die Argumente der Pi-OS-Vorlage genau", () => {
    expect(buildRunArgs(piOs)).toEqual([
      "run", "-d", "--name", "sh-pi-os",
      "--label", `${MANAGED_LABEL}=true`, "--label", `${TEMPLATE_LABEL}=pi-os`,
      "--restart", "no",
      "-p", "22", "-p", "3100",
      ...extra(piOs),
      "sessionharbor/pi-os:latest",
    ]);
  });

  it("bindet lokale Ports an 127.0.0.1", () => {
    const t = { ...piOs, ports: [{ containerPort: 22, label: "SSH", bind: "local" as const }] };
    const a = buildRunArgs(t);
    expect(a).toContain("127.0.0.1::22");
    expect(a).not.toContain("22");
  });

  it("hält einen Env-Wert mit Leerzeichen und Apostroph in einem Argument", () => {
    const t = { ...piOs, extraOptions: "", env: [{ name: "X", value: "a b'c" }] };
    const a = buildRunArgs(t);
    expect(a).toContain("X=a b'c");
    expect(a[a.indexOf("X=a b'c") - 1]).toBe("-e");
  });

  it("nimmt bei Quelle image das Image unverändert", () => {
    const t: DockerTemplate = { ...piOs, extraOptions: "", source: { kind: "image", image: "nginx:1.27" } };
    expect(imageTagOf(t)).toBe("nginx:1.27");
    expect(buildRunArgs(t).at(-1)).toBe("nginx:1.27");
  });

  it("wirft bei ungültigen Extra-Optionen", () => {
    expect(() => buildRunArgs({ ...piOs, extraOptions: "--label x=y" })).toThrow();
  });
});

describe("Vorschau", () => {
  it("markiert gefährlich und offen", () => {
    const p = previewCommand(piOs);
    expect(p.dangerous).toBe(true);
    expect(p.exposed).toBe(true);
    expect(p.command.startsWith("docker run -d --name sh-pi-os ")).toBe(true);
  });

  it("setzt Anführungszeichen nur wo nötig und meldet lokal als nicht offen", () => {
    const t = { ...piOs, extraOptions: "", ports: [{ containerPort: 22, label: "S", bind: "local" as const }], env: [{ name: "X", value: "a b" }] };
    const p = previewCommand(t);
    expect(p.exposed).toBe(false);
    expect(p.dangerous).toBe(false);
    expect(p.command).toContain("-e 'X=a b'");
    expect(p.command).toContain("-p 127.0.0.1::22");
  });
});

describe("generatePassword", () => {
  it("liefert 20 erlaubte Zeichen, jedes Mal anders", () => {
    const a = generatePassword();
    expect(a).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789]{20}$/);
    expect(generatePassword()).not.toBe(a);
  });
});
