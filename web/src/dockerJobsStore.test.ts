import { describe, expect, it } from "vitest";
import { createAnswerSlot } from "./answerSlot";
import { addJob, clearAll, forgetHost, generation, pendingSecrets, JOBS_MAX, addSecret, nextSecret, parseJobs, removeSecret, serializeJobs, SECRETS_MAX, type PendingSecret, type StoredJob } from "./dockerJobsStore";

const ID = "123e4567-e89b-42d3-a456-426614174000";
const job = (patch: Partial<StoredJob> = {}): StoredJob => ({ hostId: "pi", jobId: ID, templateId: "pi-os", ...patch });
const sec = (n: number, hostId = "pi"): PendingSecret => ({ hostId, jobId: "j" + n, templateId: "t", user: "u" + n, password: "p" + n });

describe("parseJobs", () => {
  it("liest gültige Einträge", () => {
    expect(parseJobs(serializeJobs([job()]))).toEqual([job()]);
  });
  it("ignoriert Unsinn, falsche Typen, falsche IDs und Überlängen", () => {
    expect(parseJobs(null)).toEqual([]);
    expect(parseJobs("kein json")).toEqual([]);
    expect(parseJobs('{"a":1}')).toEqual([]);
    const bad = [job({ jobId: "../x" }), job({ templateId: "x".repeat(100) }), job({ hostId: "" }), { hostId: 1, jobId: ID, templateId: "a" }, null, job()];
    expect(parseJobs(JSON.stringify(bad))).toEqual([job()]);
  });
  it("begrenzt die Zahl und enthält nie Geheimnisse", () => {
    const many = Array.from({ length: JOBS_MAX + 5 }, () => job());
    expect(parseJobs(JSON.stringify(many))).toHaveLength(JOBS_MAX);
    expect(serializeJobs([{ ...job(), password: "geheim" } as StoredJob])).not.toContain("geheim");
  });
});

describe("Warteschlange der Einmal-Passwörter", () => {
  it("zeigt je Host den ersten Eintrag, überschreibt nichts, entfernt gezielt", () => {
    let q: PendingSecret[] = [];
    q = addSecret(q, sec(1));
    q = addSecret(q, sec(2, "7"));
    q = addSecret(q, sec(3));
    expect(nextSecret(q, "pi")?.user).toBe("u1");
    expect(nextSecret(q, "7")?.user).toBe("u2");
    q = removeSecret(q, nextSecret(q, "pi")!);
    expect(nextSecret(q, "pi")?.user).toBe("u3");
  });
  it("wirft bei Überlauf den ältesten weg", () => {
    let q: PendingSecret[] = [];
    for (let i = 0; i < SECRETS_MAX + 1; i++) q = addSecret(q, sec(i));
    expect(q).toHaveLength(SECRETS_MAX);
    expect(q[0]!.user).toBe("u1");
  });
});

describe("createAnswerSlot", () => {
  it("löst bei einer zweiten Abfrage die erste mit undefined auf", async () => {
    const slot = createAnswerSlot<string>();
    const first = slot.ask();
    const second = slot.ask();
    expect(await first).toBeUndefined();
    slot.resolve("pw");
    expect(await second).toBe("pw");
  });
  it("cancel löst auf und leert den Zustand", async () => {
    const slot = createAnswerSlot<string>();
    const p = slot.ask();
    expect(slot.pending()).toBe(true);
    slot.cancel();
    expect(await p).toBeUndefined();
    expect(slot.pending()).toBe(false);
    slot.resolve("spät");
  });
});

describe("addJob", () => {
  it("schreibt den Auftrag sofort in den Storage und ersetzt keine anderen Hosts", () => {
    const store = new Map<string, string>([["sh.dockerJobs", serializeJobs([job({ hostId: "7" })])]]);
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const id = "11111111-2222-3333-4444-555555555555";
    addJob("pi", { jobId: id, templateId: "client-host" });
    addJob("pi", { jobId: id, templateId: "client-host" });
    const all = parseJobs(store.get("sh.dockerJobs") ?? null);
    expect(all.filter((j) => j.hostId === "pi")).toEqual([{ hostId: "pi", jobId: id, templateId: "client-host" }]);
    expect(all.some((j) => j.hostId === "7")).toBe(true);
  });
});

describe("Abmelden und Host entfernen", () => {
  it("clearAll leert Warteschlange und Storage-Schlüssel", () => {
    const store = new Map<string, string>([["sh.dockerJobs", serializeJobs([job()])]]);
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    pendingSecrets.add(sec(1));
    clearAll();
    expect(pendingSecrets.snapshot()).toEqual([]);
    expect(store.has("sh.dockerJobs")).toBe(false);
  });
  it("verwirft Einträge aus Abfragen mit alter Generation", () => {
    const old = generation();
    clearAll();
    expect(pendingSecrets.addIf(old, sec(1))).toBe(false);
    expect(pendingSecrets.snapshot()).toEqual([]);
    expect(pendingSecrets.addIf(generation(), sec(2))).toBe(true);
    clearAll();
  });
  it("forgetHost entfernt nur diesen Host", () => {
    const store = new Map<string, string>([["sh.dockerJobs", serializeJobs([job(), job({ hostId: "7" })])]]);
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    pendingSecrets.add(sec(1, "pi"));
    pendingSecrets.add(sec(2, "7"));
    forgetHost("7");
    expect(pendingSecrets.snapshot().map((x) => x.hostId)).toEqual(["pi"]);
    expect(parseJobs(store.get("sh.dockerJobs") ?? null).map((j) => j.hostId)).toEqual(["pi"]);
    clearAll();
  });
});
