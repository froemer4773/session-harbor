import { expect, test } from "vitest";
import { createInstaller } from "./install";

// Browser-Ereignis mit prompt() und userChoice nachgebaut.
function offerEvent(outcome: "accepted" | "dismissed") {
  const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }>; prompted: number };
  e.prompted = 0;
  e.prompt = async () => {
    e.prompted++;
  };
  e.userChoice = Promise.resolve({ outcome });
  return e;
}

test("ohne Angebot des Browsers: keine Installation, install() meldet unavailable", async () => {
  const inst = createInstaller(new EventTarget());
  expect(inst.state()).toBe("none");
  expect(await inst.install()).toBe("unavailable");
});

test("Angebot wird gemerkt und unterdrückt das Mini-Banner, install() fragt genau einmal", async () => {
  const target = new EventTarget();
  const inst = createInstaller(target);
  let changes = 0;
  inst.subscribe(() => changes++);
  const e = offerEvent("accepted");
  target.dispatchEvent(e);
  expect(e.defaultPrevented).toBe(true);
  expect(inst.state()).toBe("available");
  expect(await inst.install()).toBe("accepted");
  expect(e.prompted).toBe(1);
  // Das Ereignis ist verbraucht, ein zweiter Aufruf fragt nicht noch einmal.
  expect(inst.state()).toBe("none");
  expect(await inst.install()).toBe("unavailable");
  expect(e.prompted).toBe(1);
  expect(changes).toBeGreaterThanOrEqual(2);
});

test("abgelehnt: Ergebnis dismissed, Angebot weg; appinstalled setzt installed", async () => {
  const target = new EventTarget();
  const inst = createInstaller(target);
  target.dispatchEvent(offerEvent("dismissed"));
  expect(await inst.install()).toBe("dismissed");
  target.dispatchEvent(new Event("appinstalled"));
  expect(inst.state()).toBe("installed");
});
