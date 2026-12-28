import { describe, expect, it, vi } from "vitest";
import { onReauthNeeded, startDownload } from "./filesApi";

const answer = (status: number, code: string) =>
  (async () => new Response(JSON.stringify({ error: "x", code }), { status })) as typeof fetch;

describe("onReauthNeeded", () => {
  it("meldet nur die fehlende Bestätigung", async () => {
    const listener = vi.fn();
    onReauthNeeded(listener);
    await startDownload("/u", () => {}, { fetch: answer(403, "files.outsideRoot"), begin: () => {} });
    expect(listener).not.toHaveBeenCalled();
    await startDownload("/u", () => {}, { fetch: answer(403, "common.reauth"), begin: () => {} });
    expect(listener).toHaveBeenCalledTimes(1);
    onReauthNeeded(null);
  });
});
