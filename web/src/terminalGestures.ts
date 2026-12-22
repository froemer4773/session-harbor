// Reine Hilfen für Wischen und Zwischenablage im Terminal (ohne DOM, damit testbar).

/** SGR-Mausrad-Sequenz: Taste 64 = Rad hoch, 65 = Rad runter; Spalte und Zeile zählen ab 1. */
export function wheelSequence(dir: "up" | "down", col: number, row: number): string {
  return `\x1b[<${dir === "up" ? 64 : 65};${Math.max(1, col)};${Math.max(1, row)}M`;
}

/**
 * Wandelt eine Fingerbewegung in ganze Zeilenschritte um. `dy` ist die neue Bewegung in Pixeln
 * (positiv = Finger nach unten), `rest` der Rest aus früheren Bewegungen. Finger nach unten zeigt
 * früheren Text, das ist Rad hoch (negativer Schritt = hoch).
 */
export function takeSteps(rest: number, dy: number, lineHeight: number): { steps: number; rest: number } {
  if (!(lineHeight > 0)) return { steps: 0, rest };
  const total = rest + dy;
  const steps = Math.trunc(total / lineHeight);
  return { steps, rest: total - steps * lineHeight };
}

export interface BufferLine {
  /** Zeilentext ohne Kürzen am Ende. */
  text: string;
  /** Diese Zeile setzt die vorherige fort (Umbruch durch die Terminalbreite). */
  wrapped: boolean;
}

/** Setzt umgebrochene Zeilen wieder zusammen, kürzt Zeilenenden und entfernt leere Zeilen am Ende. */
export function joinWrapped(lines: BufferLine[]): string {
  const out: string[] = [];
  for (const l of lines) {
    if (l.wrapped && out.length > 0) out[out.length - 1] += l.text;
    else out.push(l.text);
  }
  const trimmed = out.map((s) => s.replace(/\s+$/, ""));
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === "") trimmed.pop();
  return trimmed.join("\n");
}
