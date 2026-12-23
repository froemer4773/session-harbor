import { ReactNode } from "react";
import { createPortal } from "react-dom";

// Blatt über der ganzen Seite. Es hängt direkt unter <body>: Das Terminalfeld ist eine Glasfläche mit
// backdrop-filter und overflow: hidden, dort würde ein „fixed“-Blatt auf die Feldgröße beschnitten
// (am Handy bei offener Tastatur nur wenige Zeilen hoch, die Liste ließ sich nicht erreichen).
// `className` steht am Hintergrund und gibt einem Blatt eigene Maße.
export function Sheet({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return createPortal(
    <div className={`clip-backdrop ${className}`.trim()} role="dialog" aria-modal="true" aria-label={label}>
      <div className="clip-sheet glass">{children}</div>
    </div>,
    document.body,
  );
}
