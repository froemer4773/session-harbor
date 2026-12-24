const WINDOW_MS = 15 * 60 * 1000;
/** Ab dieser Zahl von Einträgen werden abgelaufene entfernt. */
const SWEEP_AT = 1000;
/** Härteste Obergrenze: darüber fallen die ältesten Einträge weg (Angreifer mit immer neuen Namen oder Adressen). */
const HARD_MAX = 20_000;

export interface Lockout {
  isLocked(key: string, max?: number): boolean;
  recordFailure(key: string): void;
  clear(key: string): void;
  size(): number;
}

/** Zähler für Fehlversuche je Schlüssel (nur im Speicher). `windowMs` ist das Zeitfenster bis zum Zurücksetzen. */
export function createLockout(now: () => number = Date.now, windowMs = WINDOW_MS, defaultMax = 5): Lockout {
  const failures = new Map<string, { count: number; resetAt: number }>();

  // Die Bereinigung läuft höchstens einmal je Sekunde, sonst würde jeder Versuch die ganze Tabelle durchgehen.
  let lastSweep = -Infinity;

  function sweep(t: number): void {
    if (t - lastSweep >= 1000) {
      lastSweep = t;
      for (const [k, f] of failures) if (f.resetAt <= t) failures.delete(k);
    }
    if (failures.size > HARD_MAX) {
      // Auf 90 % kürzen, damit nicht jeder weitere Versuch erneut kürzt. Zuerst fallen die ältesten Einträge mit nur
      // einem Fehlversuch weg (Angreifer mit immer neuen Namen), erst danach alles Übrige: Einträge nahe an der
      // Sperrgrenze lassen sich so nicht durch Fluten mit fremden Schlüsseln verdrängen. Map: erste = älteste.
      const target = HARD_MAX * 0.9;
      for (const [k, f] of failures) {
        if (failures.size <= target) break;
        if (f.count <= 1) failures.delete(k);
      }
      for (const k of failures.keys()) {
        if (failures.size <= target) break;
        failures.delete(k);
      }
    }
  }

  return {
    isLocked(key, max = defaultMax) {
      const f = failures.get(key);
      return !!f && f.resetAt > now() && f.count >= max;
    },
    recordFailure(key) {
      const t = now();
      const f = failures.get(key);
      const cur = f && f.resetAt > t ? f : { count: 0, resetAt: t + windowMs };
      cur.count += 1;
      failures.set(key, cur);
      if (failures.size > SWEEP_AT) sweep(t);
    },
    clear(key) {
      failures.delete(key);
    },
    size: () => failures.size,
  };
}
