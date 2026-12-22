import { describe, expect, it } from "vitest";
import { isComplete, moveItem, removeItem, updateItem } from "./paletteEdit";

describe("moveItem", () => {
  it("tauscht mit dem Nachbarn", () => {
    expect(moveItem([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 1, 1)).toEqual([1, 3, 2]);
  });
  it("lässt die Liste an den Rändern unverändert", () => {
    const l = [1, 2, 3];
    expect(moveItem(l, 0, -1)).toBe(l);
    expect(moveItem(l, 2, 1)).toBe(l);
    expect(moveItem(l, 5, 1)).toBe(l);
  });
});

describe("removeItem / updateItem", () => {
  it("entfernt und ändert genau einen Eintrag, ohne die Eingabe zu verändern", () => {
    const l = [
      { label: "a", text: "x", send: false },
      { label: "b", text: "y", send: false },
    ];
    expect(removeItem(l, 0)).toEqual([l[1]]);
    expect(updateItem(l, 1, { send: true })).toEqual([l[0], { label: "b", text: "y", send: true }]);
    expect(l[1]!.send).toBe(false);
  });
});

describe("isComplete", () => {
  it("verlangt Beschriftung und Text", () => {
    expect(isComplete({ label: "a", text: "b", send: false })).toBe(true);
    expect(isComplete({ label: " ", text: "b", send: false })).toBe(false);
    expect(isComplete({ label: "a", text: "", send: false })).toBe(false);
  });
});
