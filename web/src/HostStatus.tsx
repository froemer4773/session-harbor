import { useEffect, useState } from "react";
import { dateOnly, HostCheck, HostInfo, loadHost } from "./Host";
import type { Translate } from "./i18n";
import { useT } from "./LanguageContext";
import { hostHref } from "./router";

type Chip = { label: string; tone: "ok" | "bad" | "muted" };


function chips(check: HostCheck, t: Translate, noSessions: boolean): Chip[] {
  if (check.connection !== "ok") {
    const label = { unreachable: t("hostStatus.unreachable"), hostkey: t("hostStatus.hostkey"), auth: t("hostStatus.auth") }[check.connection];
    return [{ label, tone: "bad" }];
  }
  return infoChips(check, t, noSessions);
}

// Die Werte von `login.state` kommen so von der Schnittstelle; angezeigt wird der Text aus dem Wörterbuch.
function infoChips(info: HostInfo, t: Translate, noSessions: boolean): Chip[] {
  const login = info.login;
  let loginChip: Chip;
  if (login.state === "angemeldet") {
    loginChip =
      login.expired && login.expiresAt
        ? { label: t("hostStatus.loginExpired", { date: dateOnly(login.expiresAt) }), tone: "bad" }
        : { label: login.expiresAt ? t("hostStatus.loginUntil", { date: dateOnly(login.expiresAt) }) : t("hostStatus.loginOk"), tone: "ok" };
  } else if (login.state === "nicht angemeldet") {
    loginChip = { label: t("hostStatus.loginNone"), tone: "bad" };
  } else if (login.state === "nicht installiert") {
    loginChip = { label: t("hostStatus.loginNotInstalled"), tone: "muted" };
  } else {
    loginChip = { label: t("hostStatus.loginUnknown"), tone: "muted" };
  }
  const dockerChips: Chip[] = info.docker.installed
    ? [{ label: info.docker.usable ? t("hostStatus.dockerOk") : t("hostStatus.dockerUnusable"), tone: info.docker.usable ? "ok" : "bad" }]
    : [];
  if (noSessions) return dockerChips;
  return [
    // tmux erscheint hier nur, wenn es fehlt (die Details zeigen es immer).
    ...(info.tmux.installed ? [] : [{ label: t("hostStatus.tmuxMissing"), tone: "bad" as const }]),
    { label: info.claude.installed ? t("hostStatus.claudeOk") : t("hostStatus.claudeMissing"), tone: info.claude.installed ? "ok" : "bad" },
    // Docker erscheint nur, wenn es installiert ist (nutzbar = grün, sonst rot).
    ...dockerChips,
    loginChip,
  ];
}

// Kurze Statuszeile für das Dashboard. Die Einzelheiten stehen im Reiter „Details“.
export function HostStatus({ hostId, noSessions = false, onUnauthorized }: { hostId: string; noSessions?: boolean; onUnauthorized: () => void }) {
  const t = useT();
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
    <a className="host-status" href={hostHref(hostId, "details")} aria-label={t("hostStatus.aria")}>
      {info ? (
        // Ohne lokale Sessions sind tmux, Claude und dessen Login hier ohne Belang.
        chips(info, t, noSessions).map((c) => (
          <span key={c.label} className={"chip " + c.tone}>
            {c.label}
          </span>
        ))
      ) : (
        <span className="chip muted">{t("hostStatus.checking")}</span>
      )}
    </a>
  );
}
