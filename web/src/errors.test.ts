import { afterEach, describe, expect, it } from "vitest";
import { codeText, describeError, hintText, readError } from "./errors";
import { errorText } from "./api";
import { setChoice } from "./i18n";

afterEach(() => setChoice("en"));

describe("describeError", () => {
  it("übersetzt einen bekannten Code mit Parametern in beiden Sprachen", () => {
    setChoice("en");
    expect(describeError(400, { error: "x", code: "i18n.probe", params: { name: "Ada" } })).toEqual({
      code: "i18n.probe",
      text: "Hello Ada",
    });
    setChoice("de");
    expect(describeError(400, { error: "x", code: "i18n.probe", params: { name: "Ada" } }).text).toBe("Hallo Ada");
  });

  it("nimmt bei params.reason den Text zum Grund, sonst den allgemeinen", () => {
    setChoice("en");
    const base = describeError(409, { code: "docker.notUsable", params: { reason: "unbekannt" } }).text;
    const perm = describeError(409, { code: "docker.notUsable", params: { reason: "dockerPermission" } }).text;
    expect(perm).not.toBe(base);
    expect(perm).toMatch(/group "docker"/);
    expect(describeError(409, { code: "docker.notUsable" }).text).toBe(base);
  });

  it("nimmt bei unbekanntem Code den englischen error-Text, nie den Schlüsselnamen", () => {
    expect(describeError(500, { error: "Something broke.", code: "gibt.es.nicht" })).toEqual({
      code: "gibt.es.nicht",
      text: "Something broke.",
    });
  });

  it("nimmt ohne Code den error-Text", () => {
    expect(describeError(500, { error: "Plain." })).toEqual({ code: undefined, text: "Plain." });
  });

  it("fällt ohne Körper oder mit leerem Text auf err.unknown zurück", () => {
    setChoice("en");
    expect(describeError(502, undefined).text).toBe("Error 502");
    expect(describeError(502, { error: "" }).text).toBe("Error 502");
    setChoice("de");
    expect(describeError(502, {}).text).toBe("Fehler 502");
  });

  it("übersetzt die gemeinsamen Codes in beiden Sprachen", () => {
    setChoice("en");
    expect(describeError(401, { error: "x", code: "common.unauthorized" }).text).toBe("Not signed in.");
    expect(describeError(400, { error: "x", code: "auth.passwordTooShort", params: { min: 12 } }).text).toBe(
      "The password must be at least 12 characters long.",
    );
    setChoice("de");
    expect(describeError(400, { error: "x", code: "auth.passwordTooShort", params: { min: 12 } }).text).toBe(
      "Das Passwort muss mindestens 12 Zeichen haben.",
    );
  });

  it("übersteht seltsame Körper ohne Absturz", () => {
    setChoice("en");
    expect(describeError(500, { error: 5 }).text).toBe("Error 500");
    expect(describeError(500, { code: 7 })).toEqual({ code: undefined, text: "Error 500" });
    expect(describeError(500, { code: 7, error: "Fallback." }).text).toBe("Fallback.");
    expect(describeError(500, [] as never).text).toBe("Error 500");
    expect(describeError(500, null as never).text).toBe("Error 500");
    expect(describeError(400, { code: "auth.passwordTooShort", params: 5 as never }).text).toBe(
      "The password must be at least {min} characters long.",
    );
  });
});

describe("readError", () => {
  it("liest Code und Text aus JSON", async () => {
    const res = new Response(JSON.stringify({ error: "Nope", code: "gibt.es.nicht" }), { status: 400 });
    expect(await readError(res)).toEqual({ code: "gibt.es.nicht", text: "Nope" });
  });

  it("übersteht einen Körper ohne JSON (Proxy-502 als HTML)", async () => {
    setChoice("en");
    const res = new Response("<html>Bad Gateway</html>", { status: 502 });
    expect(await readError(res)).toEqual({ code: undefined, text: "Error 502" });
  });

  it("übersteht einen leeren Körper", async () => {
    setChoice("de");
    expect((await readError(new Response(null, { status: 503 }))).text).toBe("Fehler 503");
  });

  it("liest Arrays, null und Zahlen als Körper ohne Absturz", async () => {
    setChoice("en");
    for (const raw of ["[1,2]", "null", "5", '"text"']) {
      expect((await readError(new Response(raw, { status: 500 }))).text, raw).toBe("Error 500");
    }
  });

  it("errorText ist die Kurzform", async () => {
    expect(await errorText(new Response(JSON.stringify({ error: "Kurz" }), { status: 400 }))).toBe("Kurz");
  });
});

describe("hintText", () => {
  it("übersetzt einen bekannten hintCode in beiden Sprachen", () => {
    setChoice("en");
    expect(hintText("hostkey", "Alt")).toMatch(/^The host key does not match/);
    setChoice("de");
    expect(hintText("hostkey", "Alt")).toMatch(/^Der Host-Schlüssel stimmt nicht/);
  });

  it("übersetzt die Docker-Hinweise in beiden Sprachen", () => {
    for (const code of ["dockerPermission", "dockerDaemon", "dockerOther"]) {
      for (const lang of ["en", "de"] as const) {
        setChoice(lang);
        const text = hintText(code, "Fallback");
        expect(text).not.toBe("Fallback");
        expect(text).toMatch(/docker/i);
      }
    }
  });

  it("fällt bei unbekanntem oder fehlendem Code auf hint zurück", () => {
    expect(hintText("gibt.es.nicht", "Fallback")).toBe("Fallback");
    expect(hintText(undefined, "Nur Hinweis")).toBe("Nur Hinweis");
  });

  it("liefert ohne Code und Hinweis undefined", () => {
    expect(hintText(undefined, undefined)).toBeUndefined();
    expect(hintText("gibt.es.nicht", undefined)).toBeUndefined();
  });
});

describe("codeText", () => {
  it("übersetzt einen bekannten Code in beiden Sprachen", () => {
    setChoice("en");
    expect(codeText("backup.skipExists", "x")).toBe("A Claude Code session with this name already exists.");
    setChoice("de");
    expect(codeText("backup.skipExists", "x")).not.toBe("x");
    expect(codeText("backup.skipExists", "x")).toMatch(/Name/);
  });

  it("nimmt bei unbekanntem oder fehlendem Code den mitgelieferten Text", () => {
    setChoice("en");
    expect(codeText("gibt.es.nicht", "Fallback.")).toBe("Fallback.");
    expect(codeText(undefined, "Fallback.")).toBe("Fallback.");
  });
});
