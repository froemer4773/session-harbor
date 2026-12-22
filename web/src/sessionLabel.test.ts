import { expect, test } from "vitest";
import { sessionLabel } from "./useSessions";

test("sessionLabel zeigt den Anzeigenamen, sonst den tmux-Namen", () => {
  expect(sessionLabel({ name: "tm", displayName: "Mein Projekt" })).toBe("Mein Projekt");
  expect(sessionLabel({ name: "tm", displayName: null })).toBe("tm");
});
