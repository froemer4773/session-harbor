import { useEffect, useState } from "react";
import { dateOnly, HostCheck, HostInfo, loadHost } from "./Host";
import { hostHref } from "./router";

type Chip = { label: string; tone: "ok" | "bad" | "muted" };

function chips(check: HostCheck): Chip[] {
  if (check.connection !== "ok") {
    const label = { unreachable: "✗ nicht erreichbar", hostkey: "✗ Fingerabdruck geändert", auth: "✗ Schlüssel fehlt auf dem Host" }[check.connection];
    return [{ label, tone: "bad" }];
  }
  return infoChips(check);
}

function infoChips(info: HostInfo): Chip[] {
  const login = info.login;
  let loginChip: Chip;
  if (login.state === "angemeldet") {
    loginChip =
      login.expired && login.expiresAt
        ? { label: `Login ⚠ abgelaufen seit ${dateOnly(login.expiresAt)}`, tone: "bad" }
        : { label: login.expiresAt ? `Login ✓ bis ${dateOnly(login.expiresAt)}` : "Login ✓", tone: "ok" };
  } else if (login.state === "nicht angemeldet") {
    loginChip = { label: "Login ✗ nicht angemeldet", tone: "bad" };
  } else if (login.state === "nicht installiert") {
    loginChip = { label: "Login –", tone: "muted" };
  } else {
    loginChip = { label: "Login ? nicht prüfbar", tone: "muted" };
  }
  return [
    // tmux erscheint hier nur, wenn es fehlt (die Details zeigen es immer).
    ...(info.tmux.installed ? [] : [{ label: "tmux ✗ fehlt", tone: "bad" as const }]),
    { label: info.claude.installed ? "Claude Code ✓" : "Claude Code ✗ fehlt", tone: info.claude.installed ? "ok" : "bad" },
    loginChip,
  ];
}

// Kurze Statuszeile für das Dashboard. Die Einzelheiten stehen im Reiter „Details“.
export function HostStatus({ hostId, onUnauthorized }: { hostId: string; onUnauthorized: () => void }) {
  const [info, setInfo] = useState<HostCheck | null>(null);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    void loadHost(hostId).then((r) => {
      if (cancelled) return;
      if (r.kind === "unauthorized") onUnauthorized();
      else if (r.kind === "ok") setInfo(r.check);
    });
    return () => {
      cancelled = true;
    };
  }, [hostId, onUnauthorized]);

  return (
    <a className="host-status" href={hostHref(hostId, "details")} aria-label="Host-Status, Einzelheiten öffnen">
      {info ? (
        chips(info).map((c) => (
          <span key={c.label} className={"chip " + c.tone}>
            {c.label}
          </span>
        ))
      ) : (
        <span className="chip muted">prüfe …</span>
      )}
    </a>
  );
}
