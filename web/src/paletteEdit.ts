// Reine Listenfunktionen für die Palette (ohne DOM, damit testbar).

export interface PaletteItem {
  label: string;
  text: string;
  send: boolean;
}

/** Verschiebt den Eintrag `i` um eine Stelle (-1 hoch, +1 runter). Außerhalb der Liste bleibt sie gleich. */
export function moveItem<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list;
  const out = list.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

export function removeItem<T>(list: T[], i: number): T[] {
  return list.filter((_, k) => k !== i);
}

export function updateItem(list: PaletteItem[], i: number, patch: Partial<PaletteItem>): PaletteItem[] {
  return list.map((e, k) => (k === i ? { ...e, ...patch } : e));
}

/** Eintrag ist speicherbar: Beschriftung und Text nicht leer. */
export function isComplete(e: PaletteItem): boolean {
  return e.label.trim() !== "" && e.text.trim() !== "";
}
