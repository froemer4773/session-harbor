import { expect, test } from "vitest";
import { isNewer } from "./version";

const v = (commit: string) => ({ version: "1.1.57", commit, builtAt: "" });

test("isNewer: nur bei zwei bekannten, verschiedenen Commits", () => {
  expect(isNewer(v("bbbbbbb"), v("aaaaaaa"))).toBe(true);
  expect(isNewer(v("aaaaaaa"), v("aaaaaaa"))).toBe(false);
  expect(isNewer(null, v("aaaaaaa"))).toBe(false);
});

test("isNewer: unbekannte Stände lösen keinen Hinweis aus", () => {
  expect(isNewer(v("unknown"), v("aaaaaaa"))).toBe(false);
  expect(isNewer(v("bbbbbbb"), v("dev"))).toBe(false);
  expect(isNewer(v("dev"), v("dev"))).toBe(false);
  expect(isNewer(v(""), v("aaaaaaa"))).toBe(false);
});
