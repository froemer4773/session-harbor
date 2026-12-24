import { useT } from "./LanguageContext";

// Gerüst: Die Container-Verwaltung kommt später. Der Reiter erscheint nur, wenn Docker auf dem Host nutzbar ist.
export function HostDocker() {
  const t = useT();
  return (
    <section className="card glass" aria-label={t("hostDocker.title")}>
      <h2>{t("hostDocker.title")}</h2>
      <p className="muted">{t("hostDocker.placeholder")}</p>
    </section>
  );
}
