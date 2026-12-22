import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { sendError } from "./errors.js";

async function antwort(handler: Parameters<ReturnType<typeof Fastify>["get"]>[1]) {
  const app = Fastify();
  app.get("/x", handler);
  const res = await app.inject({ method: "GET", url: "/x" });
  await app.close();
  return res;
}

describe("sendError", () => {
  it("sendet Status, Text und Code ohne params, wenn keine übergeben sind", async () => {
    const res = await antwort((_req, reply) => sendError(reply, 409, "demo.taken", "Name is taken."));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "Name is taken.", code: "demo.taken" });
  });

  it("lässt leere params weg", async () => {
    const res = await antwort((_req, reply) => sendError(reply, 400, "demo.bad", "Bad.", {}));
    expect(res.json()).toEqual({ error: "Bad.", code: "demo.bad" });
  });

  it("sendet params, wenn welche da sind", async () => {
    const res = await antwort((_req, reply) =>
      sendError(reply, 400, "demo.max", "At most 3.", { max: 3, name: "a" }),
    );
    expect(res.json()).toEqual({ error: "At most 3.", code: "demo.max", params: { max: 3, name: "a" } });
  });

  it("mischt zusätzliche Felder in den Körper, ohne code und error zu überschreiben", async () => {
    const res = await antwort((_req, reply) =>
      sendError(reply, 409, "demo.need", "Need it.", undefined, { fingerprintRequired: true, code: "x" }),
    );
    expect(res.json()).toEqual({ error: "Need it.", code: "demo.need", fingerprintRequired: true });
  });

  it("lässt params nicht über zusätzliche Felder setzen oder überschreiben", async () => {
    const res = await antwort((_req, reply) =>
      sendError(reply, 400, "demo.max", "At most 3.", { max: 3 }, { params: { max: 99 }, x: 1 }),
    );
    expect(res.json()).toEqual({ error: "At most 3.", code: "demo.max", params: { max: 3 }, x: 1 });
    const ohne = await antwort((_req, reply) =>
      sendError(reply, 400, "demo.bad", "Bad.", undefined, { params: { max: 99 } }),
    );
    expect(ohne.json()).toEqual({ error: "Bad.", code: "demo.bad" });
  });
});
