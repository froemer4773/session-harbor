import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.fn();
const startAuthentication = vi.fn();
vi.mock("./api", () => ({ call: (...a: unknown[]) => call(...a) }));
vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: (...a: unknown[]) => startAuthentication(...a) }));

const { withReauth } = await import("./authConfig");

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  call.mockReset();
  startAuthentication.mockReset();
});

describe("withReauth", () => {
  it("403 common.reauth: Passkey bestätigen und die Anfrage wiederholen", async () => {
    call.mockImplementation(async (_m: string, url: string) =>
      url.endsWith("/options") ? json(200, { challengeId: "c", options: {} }) : json(200, { ok: true }),
    );
    startAuthentication.mockResolvedValue({});
    const send = vi.fn().mockResolvedValueOnce(json(403, { code: "common.reauth" })).mockResolvedValueOnce(json(200, { done: 1 }));
    const res = await withReauth(send, vi.fn(), vi.fn());
    expect(send).toHaveBeenCalledTimes(2);
    expect(startAuthentication).toHaveBeenCalledTimes(1);
    expect(res?.status).toBe(200);
  });

  it("anderes 403 (docker.notManaged): unverändert zurück, keine Passkey-Abfrage", async () => {
    const send = vi.fn().mockResolvedValue(json(403, { code: "docker.notManaged" }));
    const res = await withReauth(send, vi.fn(), vi.fn());
    expect(send).toHaveBeenCalledTimes(1);
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(res?.status).toBe(403);
  });

  it("kein 403: unverändert zurück", async () => {
    const send = vi.fn().mockResolvedValue(json(200, {}));
    const res = await withReauth(send, vi.fn(), vi.fn());
    expect(res?.status).toBe(200);
    expect(startAuthentication).not.toHaveBeenCalled();
  });
});
