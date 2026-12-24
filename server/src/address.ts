import { isIPv6 } from "node:net";

/** Löst eine IPv6-Adresse (auch mit „::“ und eingebetteter IPv4) in 8 Gruppen zu je 16 Bit auf. */
function groups(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // Eingebettete IPv4 am Ende (z. B. ::ffff:203.0.113.5) in zwei Gruppen umrechnen.
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = [v4[2], v4[3], v4[4], v4[5]].map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return null;
    text = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? all : null;
}

/**
 * Schlüssel für Zähler und Sperren je Adresse. IPv4-gemappte IPv6-Adressen (::ffff:a.b.c.d) zählen als die IPv4-Adresse,
 * übrige IPv6-Adressen als ihr /64-Netz (ein Anschluss hat meist ein ganzes /64 und könnte sonst beliebig viele
 * „neue“ Adressen nutzen). IPv4 und alles Unerkannte bleibt unverändert. Das Log behält die echte Adresse.
 */
export function addressKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const g = groups(ip);
  if (!g) return ip;
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) return `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
  return `v6/${g.slice(0, 4).map((n) => n.toString(16)).join(":")}`;
}

/**
 * Hinweis für das Log beim Start: Ohne TRUSTED_PROXIES vertraut die App `X-Forwarded-For` aus dem ganzen lokalen Netz.
 * Lauscht sie dann auch noch im Netz (nicht nur auf Loopback), kann dort jedes Gerät seine Adresse fälschen und die
 * Sperre je Adresse umgehen. Sonst `null`.
 */
export function proxyWarning(env: { TRUSTED_PROXIES?: string; HOST?: string }): string | null {
  if (env.TRUSTED_PROXIES?.trim()) return null;
  const host = (env.HOST ?? "127.0.0.1").trim();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return null;
  return `TRUSTED_PROXIES ist nicht gesetzt, die App lauscht aber auf ${host}: X-Forwarded-For wird aus dem ganzen lokalen Netz geglaubt, die Sperre je Adresse lässt sich dort umgehen. Setze TRUSTED_PROXIES auf die Adresse des Reverse Proxys (README, Abschnitt Einstellungen).`;
}
