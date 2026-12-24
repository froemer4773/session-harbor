// Das Zeichen von SessionHarbor (Limetten-Kachel), z. B. in der Seitenleiste und an von der App verwalteten Containern.
// `size` ist die Höhe in Pixeln; das Bild ist etwas breiter als hoch (36 : 30).
export function LogoTile({ size = 30 }: { size?: number }) {
  return <img className="brand-mark" src="/app-icon.png" alt="" aria-hidden="true" width={Math.round((size * 36) / 30)} height={size} style={size === 30 ? undefined : { height: size }} />;
}
