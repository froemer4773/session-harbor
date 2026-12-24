import { expect, test } from "vitest";
import { hostHref, parseHash } from "./router";

test("Adresse des Reiters Docker wird erkannt und gebildet", () => {
  expect(parseHash("#/hosts/pi/docker")).toEqual({ name: "host", id: "pi", tab: "docker" });
  expect(hostHref("pi", "docker")).toBe("#/hosts/pi/docker");
});
