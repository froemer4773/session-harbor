import { describe, expect, it } from "vitest";
import { emptyTemplate, fromTemplate, removePort, slugify, toPayload, validateDraft, type TemplateDraft } from "./dockerTemplateEdit";

const ok = (patch: Partial<TemplateDraft> = {}): TemplateDraft => ({
  ...emptyTemplate(),
  id: "demo",
  title: "Demo",
  containerName: "demo",
  image: "debian:12",
  ...patch,
});

describe("validateDraft", () => {
  it("die leere Vorlage ist ungültig, zuerst wegen des Titels", () => {
    expect(validateDraft(emptyTemplate())).toBe("docker.err.titleEmpty");
  });

  it("ein gültiger Entwurf ergibt undefined", () => {
    expect(validateDraft(ok())).toBeUndefined();
  });

  it("Titel: leer oder nur Leerzeichen, zu lang", () => {
    expect(validateDraft(ok({ title: "   " }))).toBe("docker.err.titleEmpty");
    expect(validateDraft(ok({ title: "x".repeat(41) }))).toBe("docker.err.titleTooLong");
    expect(validateDraft(ok({ title: "x".repeat(40) }))).toBeUndefined();
    // Länge wie der Server auf dem ungetrimmten Wert
    expect(validateDraft(ok({ title: "x".repeat(40) + " " }))).toBe("docker.err.titleTooLong");
  });

  it("Titel mit Steuerzeichen ist ungültig, nicht leer", () => {
    expect(validateDraft(ok({ title: "a\tb" }))).toBe("docker.err.titleInvalid");
  });

  it("id: Format und Doppelte in der Liste", () => {
    expect(validateDraft(ok({ id: "" }))).toBe("docker.err.idInvalid");
    expect(validateDraft(ok({ id: "Demo" }))).toBe("docker.err.idInvalid");
    expect(validateDraft(ok({ id: "-a" }))).toBe("docker.err.idInvalid");
    expect(validateDraft(ok({ id: "a".repeat(33) }))).toBe("docker.err.idInvalid");
    const a = ok({ id: "a" });
    const b = ok({ id: "a" });
    expect(validateDraft(a, [a])).toBeUndefined();
    expect(validateDraft(a, [a, b])).toBe("docker.err.idDuplicate");
  });

  it("Container-Name", () => {
    expect(validateDraft(ok({ containerName: "" }))).toBe("docker.err.containerNameInvalid");
    expect(validateDraft(ok({ containerName: "_x" }))).toBe("docker.err.containerNameInvalid");
    expect(validateDraft(ok({ containerName: "a b" }))).toBe("docker.err.containerNameInvalid");
    expect(validateDraft(ok({ containerName: "My_App.1-x" }))).toBeUndefined();
  });

  it("Image: leer, führendes Minus, Leerraum", () => {
    expect(validateDraft(ok({ image: "" }))).toBe("docker.err.imageEmpty");
    expect(validateDraft(ok({ image: "  " }))).toBe("docker.err.imageEmpty");
    expect(validateDraft(ok({ image: "-v x" }))).toBe("docker.err.imageInvalid");
    expect(validateDraft(ok({ image: "a b" }))).toBe("docker.err.imageInvalid");
  });

  it("Dockerfile: braucht FROM (auch klein), Länge", () => {
    expect(validateDraft(ok({ kind: "dockerfile", dockerfile: "RUN x" }))).toBe("docker.err.dockerfileNoFrom");
    expect(validateDraft(ok({ kind: "dockerfile", dockerfile: "" }))).toBe("docker.err.dockerfileNoFrom");
    expect(validateDraft(ok({ kind: "dockerfile", dockerfile: "from debian:12\nRUN x" }))).toBeUndefined();
    expect(validateDraft(ok({ kind: "dockerfile", dockerfile: "FROM a\n" + "x".repeat(20_000) }))).toBe("docker.err.dockerfileTooLong");
  });

  it("das Image zählt nur bei Quelle Image, das Dockerfile nur bei Quelle Dockerfile", () => {
    expect(validateDraft(ok({ kind: "dockerfile", dockerfile: "FROM a", image: "" }))).toBeUndefined();
    expect(validateDraft(ok({ kind: "image", dockerfile: "", image: "a" }))).toBeUndefined();
  });

  it("Ports: Bereich, ganze Zahl, Beschriftung, Anzahl", () => {
    const port = (containerPort: string, label = "") => ({ containerPort, label, bind: "local" as const });
    expect(validateDraft(ok({ ports: [port("")] }))).toBe("docker.err.portInvalid");
    expect(validateDraft(ok({ ports: [port("0")] }))).toBe("docker.err.portInvalid");
    expect(validateDraft(ok({ ports: [port("65536")] }))).toBe("docker.err.portInvalid");
    expect(validateDraft(ok({ ports: [port("22.5")] }))).toBe("docker.err.portInvalid");
    expect(validateDraft(ok({ ports: [port("22x")] }))).toBe("docker.err.portInvalid");
    expect(validateDraft(ok({ ports: [port("65535", "x".repeat(41))] }))).toBe("docker.err.portLabelTooLong");
    expect(validateDraft(ok({ ports: [port("22", "SSH")] }))).toBeUndefined();
    expect(validateDraft(ok({ ports: Array.from({ length: 11 }, () => port("80")) }))).toBe("docker.err.tooManyPorts");
  });

  it("Umgebung: Name, Wert, Anzahl", () => {
    expect(validateDraft(ok({ env: [{ name: "1A", value: "" }] }))).toBe("docker.err.envNameInvalid");
    expect(validateDraft(ok({ env: [{ name: "A-B", value: "" }] }))).toBe("docker.err.envNameInvalid");
    expect(validateDraft(ok({ env: [{ name: "A", value: "x\ny" }] }))).toBe("docker.err.envValueInvalid");
    expect(validateDraft(ok({ env: [{ name: "A", value: "x".repeat(1001) }] }))).toBe("docker.err.envValueInvalid");
    expect(validateDraft(ok({ env: [{ name: "_A1", value: "ok" }] }))).toBeUndefined();
    expect(validateDraft(ok({ env: Array.from({ length: 31 }, (_, i) => ({ name: `V${i}`, value: "" })) }))).toBe("docker.err.tooManyEnv");
  });

  it("Neustart-Verhalten und Freitext", () => {
    expect(validateDraft(ok({ extraOptions: "x".repeat(1001) }))).toBe("docker.err.extraOptionsTooLong");
    expect(validateDraft(ok({ extraOptions: "--a\n--b" }))).toBe("docker.err.extraOptionsInvalid");
    expect(validateDraft(ok({ extraOptions: "--memory 1g" }))).toBeUndefined();
  });

  it("Benutzernamen für SSH-Schlüssel und Passwort", () => {
    expect(validateDraft(ok({ sshKeyUser: "Root" }))).toBe("docker.err.userInvalid");
    expect(validateDraft(ok({ passwordUser: "a b" }))).toBe("docker.err.userInvalid");
    expect(validateDraft(ok({ sshKeyUser: "root", passwordUser: "_user-1" }))).toBeUndefined();
  });

  it("SSH-Port: Index muss auf einen vorhandenen Port zeigen", () => {
    const ports = [{ containerPort: "22", label: "", bind: "all" as const }];
    expect(validateDraft(ok({ ports, sshPortIndex: "1" }))).toBe("docker.err.sshPortIndexInvalid");
    expect(validateDraft(ok({ ports, sshPortIndex: "x" }))).toBe("docker.err.sshPortIndexInvalid");
    expect(validateDraft(ok({ sshPortIndex: "0" }))).toBe("docker.err.sshPortIndexInvalid");
    expect(validateDraft(ok({ ports, sshPortIndex: "0" }))).toBeUndefined();
    expect(validateDraft(ok({ ports, sshPortIndex: "" }))).toBeUndefined();
  });
});

describe("toPayload", () => {
  it("wandelt Zahlenstrings in Zahlen und lässt leere optionale Felder weg", () => {
    const d = ok({
      title: "  Demo  ",
      ports: [{ containerPort: "22", label: "SSH", bind: "all" }],
      sshPortIndex: "0",
      sshKeyUser: "",
      passwordUser: "",
    });
    const [p] = toPayload([d]);
    expect(p).toEqual({
      id: "demo",
      title: "Demo",
      containerName: "demo",
      source: { kind: "image", image: "debian:12" },
      ports: [{ containerPort: 22, label: "SSH", bind: "all" }],
      env: [],
      restart: "unless-stopped",
      extraOptions: "",
      sshPortIndex: 0,
    });
    expect(p).not.toHaveProperty("sshKeyUser");
    expect(p).not.toHaveProperty("passwordUser");
  });

  it("nimmt Benutzer und Dockerfile mit, das nicht gewählte Feld bleibt weg", () => {
    const [p] = toPayload([ok({ kind: "dockerfile", dockerfile: "FROM a", image: "ignoriert", sshKeyUser: "root", passwordUser: "pi" })]);
    expect(p!.source).toEqual({ kind: "dockerfile", dockerfile: "FROM a" });
    expect(p!.sshKeyUser).toBe("root");
    expect(p!.passwordUser).toBe("pi");
  });
});

describe("fromTemplate / Umkehrung", () => {
  it("der Weg hin und zurück ändert nichts", () => {
    const t = {
      id: "x",
      title: "X",
      containerName: "x",
      source: { kind: "dockerfile" as const, dockerfile: "FROM a" },
      ports: [{ containerPort: 22, label: "SSH", bind: "local" as const }],
      env: [{ name: "A", value: "b" }],
      restart: "no" as const,
      extraOptions: "--memory 1g",
      sshKeyUser: "root",
      passwordUser: "pi",
      sshPortIndex: 0,
    };
    expect(toPayload([fromTemplate(t)])).toEqual([t]);
  });
});

describe("removePort / slugify", () => {
  it("Port entfernen verschiebt oder löscht den SSH-Port-Index", () => {
    const ports = [
      { containerPort: "1", label: "", bind: "local" as const },
      { containerPort: "2", label: "", bind: "local" as const },
      { containerPort: "3", label: "", bind: "local" as const },
    ];
    expect(removePort(ok({ ports, sshPortIndex: "2" }), 0).sshPortIndex).toBe("1");
    expect(removePort(ok({ ports, sshPortIndex: "1" }), 1).sshPortIndex).toBe("");
    expect(removePort(ok({ ports, sshPortIndex: "0" }), 2).sshPortIndex).toBe("0");
    expect(removePort(ok({ ports }), 0).ports.map((p) => p.containerPort)).toEqual(["2", "3"]);
  });

  it("slugify macht aus dem Titel eine gültige id", () => {
    expect(slugify("Debian mit SSH")).toBe("debian-mit-ssh");
    expect(slugify("  Äpfel & Birnen!! ")).toBe("pfel-birnen");
    expect(slugify("")).toBe("");
    expect(slugify("x".repeat(50)).length).toBe(32);
  });
});
