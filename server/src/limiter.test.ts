import { expect, test } from "vitest";
import { Limiter, LimiterFull } from "./limiter.js";

const tick = () => new Promise<void>((r) => setImmediate(r));

test("Limiter: nie mehr als maxConcurrent Aufgaben gleichzeitig, FIFO", async () => {
  const lim = new Limiter(2, 10);
  let running = 0;
  let peak = 0;
  const order: number[] = [];
  const job = (i: number) =>
    lim.run(async () => {
      running++;
      peak = Math.max(peak, running);
      order.push(i);
      await tick();
      running--;
      return i;
    });
  const res = await Promise.all([0, 1, 2, 3, 4, 5].map(job));
  expect(res).toEqual([0, 1, 2, 3, 4, 5]);
  expect(peak).toBe(2);
  expect(order).toEqual([0, 1, 2, 3, 4, 5]);
});

test("Limiter: bei voller Warteschlange wirft run LimiterFull", async () => {
  const lim = new Limiter(2, 3);
  const open: (() => void)[] = [];
  const block = () => lim.run(() => new Promise<void>((r) => open.push(r)));
  const ok = [block(), block(), block(), block(), block()]; // 2 laufen, 3 warten
  expect(lim.full()).toBe(true);
  await expect(lim.run(async () => 1)).rejects.toBeInstanceOf(LimiterFull);
  await expect(lim.run(async () => 1)).rejects.toBeInstanceOf(LimiterFull);
  while (open.length < 5) {
    open.forEach((r) => r());
    await tick();
  }
  open.forEach((r) => r());
  await Promise.all(ok);
});

test("Limiter: ein Fehler in der Aufgabe gibt den Platz frei", async () => {
  const lim = new Limiter(1, 1);
  await expect(lim.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
  await expect(lim.run(async () => "danach")).resolves.toBe("danach");
});
