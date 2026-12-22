import { afterEach, describe, expect, it } from "vitest";
import { describeError, readError } from "./errors";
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

  it("ordnet das alte { error: \"unauthorized\" } ohne Code common.unauthorized zu", () => {
    setChoice("en");
    expect(describeError(401, { error: "unauthorized" })).toEqual({
      code: "common.unauthorized",
      text: "Not signed in.",
    });
    setChoice("de");
    expect(describeError(401, { error: "unauthorized" }).text).toBe("Nicht angemeldet.");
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

  it("errorText ist die Kurzform", async () => {
    expect(await errorText(new Response(JSON.stringify({ error: "Kurz" }), { status: 400 }))).toBe("Kurz");
  });
});
