import { call, errorText } from "./api";
import type { PaletteItem } from "./paletteEdit";

export type PaletteResult = { ok: true; items: PaletteItem[] } | { ok: false; message: string };

async function parse(res: Response): Promise<PaletteResult> {
  if (!res.ok) return { ok: false, message: await errorText(res) };
  return { ok: true, items: ((await res.json()) as { entries: PaletteItem[] }).entries };
}

export async function loadPalette(failed: string): Promise<PaletteResult> {
  try {
    return await parse(await call("GET", "/api/palette"));
  } catch {
    return { ok: false, message: failed };
  }
}

export async function savePalette(items: PaletteItem[], failed: string): Promise<PaletteResult> {
  try {
    return await parse(await call("PUT", "/api/palette", { entries: items }));
  } catch {
    return { ok: false, message: failed };
  }
}
