import { expect, test } from "vitest";
import { createLockout } from "./lockout.js";

test("Sperre: sperrt ab dem Höchstwert und wird nach dem Fenster wieder frei", () => {
  let now = 1_000;
  const l = createLockout(() => now, 1000);
  for (let i = 0; i < 5; i++) l.recordFailure("k");
  expect(l.isLocked("k", 5)).toBe(true);
  expect(l.isLocked("k", 6)).toBe(false);
  now += 1001;
  expect(l.isLocked("k", 5)).toBe(false);
  l.recordFailure("k");
  expect(l.isLocked("k", 5)).toBe(false);
});

test("Sperre: clear löscht den Schlüssel", () => {
  const l = createLockout();
  l.recordFailure("k");
  l.clear("k");
  expect(l.size()).toBe(0);
});

test("Sperre: abgelaufene Einträge werden ab 1000 Einträgen bereinigt", () => {
  let now = 0;
  const l = createLockout(() => now, 1000);
  for (let i = 0; i < 1000; i++) l.recordFailure(`alt${i}`);
  now += 2000;
  l.recordFailure("neu");
  expect(l.size()).toBe(1);
});

test("Sperre: harte Obergrenze 20 000, die ältesten fallen weg", () => {
  const l = createLockout(() => 0, 1_000_000);
  for (let i = 0; i < 25_000; i++) l.recordFailure(`k${i}`);
  expect(l.size()).toBeLessThanOrEqual(20_000);
  expect(l.isLocked("k0", 1)).toBe(false); // ältester Eintrag ist weg
  expect(l.isLocked("k24999", 1)).toBe(true); // jüngster ist noch da
});

test("Sperre: beim Kürzen bleiben Einträge mit vielen Fehlversuchen erhalten, auch wenn sie die ältesten sind", () => {
  const l = createLockout(() => 0, 1_000_000);
  for (let i = 0; i < 15; i++) l.recordFailure("user|alice"); // ältester Eintrag, nahe an der Sperre
  for (let i = 0; i < 25_000; i++) l.recordFailure(`user|zufall${i}`); // Angreifer mit immer neuen Namen
  expect(l.size()).toBeLessThanOrEqual(20_000);
  expect(l.isLocked("user|alice", 15)).toBe(true);
});
